use crate::config::AppConfig;
use serde::Deserialize;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentState {
    Running,
    Stopped,
}

#[derive(Debug, Clone)]
pub struct PollSnapshot {
    pub state: AgentState,
    pub online_phones: usize,
}

#[derive(Debug, Deserialize)]
struct DeviceRow {
    #[serde(default)]
    online: bool,
}

#[derive(Debug, Deserialize)]
struct PairingResponse {
    pin: Option<String>,
}

/// Polls `GET /api/devices` over loopback only (127.0.0.1).
pub fn poll_agent(cfg: &AppConfig) -> PollSnapshot {
    match http_get_local(cfg.port, "/api/devices") {
        Ok(body) => {
            let devices: Vec<DeviceRow> = serde_json::from_str(&body).unwrap_or_default();
            let online_phones = devices.iter().filter(|d| d.online).count();
            PollSnapshot {
                state: AgentState::Running,
                online_phones,
            }
        }
        Err(_) => PollSnapshot {
            state: AgentState::Stopped,
            online_phones: 0,
        },
    }
}

/// Fetches the current pairing PIN from `GET /api/pairing` so the local Desktop Deck auto-pairs on first launch.
pub fn fetch_pairing_pin(cfg: &AppConfig) -> Option<String> {
    let body = http_get_local(cfg.port, "/api/pairing").ok()?;
    let parsed: PairingResponse = serde_json::from_str(&body).ok()?;
    parsed.pin.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Minimal zero-dependency HTTP/1.1 GET restricted strictly to 127.0.0.1.
fn http_get_local(port: u16, path: &str) -> Result<String, String> {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2))
        .map_err(|e| e.to_string())?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));

    let req = format!(
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nx-nookdeck: 1\r\nConnection: close\r\n\r\n",
        path, port
    );
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;

    let mut buf = Vec::with_capacity(4096);
    stream.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    parse_http_response(&buf)
}

pub fn parse_http_response(raw: &[u8]) -> Result<String, String> {
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "malformed HTTP response".to_string())?;
    let head = String::from_utf8_lossy(&raw[..split]);
    let status_line = head.lines().next().unwrap_or("");
    let code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    if !(200..300).contains(&code) {
        return Err(format!("HTTP {}", code));
    }

    let is_chunked = head.lines().any(|l| {
        l.to_ascii_lowercase().starts_with("transfer-encoding:")
            && l.to_ascii_lowercase().contains("chunked")
    });
    let body_bytes = &raw[split + 4..];
    if is_chunked {
        let decoded = decode_chunked(body_bytes)?;
        String::from_utf8(decoded).map_err(|e| e.to_string())
    } else {
        Ok(String::from_utf8_lossy(body_bytes).into_owned())
    }
}

fn decode_chunked(mut data: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let crlf = data
            .windows(2)
            .position(|w| w == b"\r\n")
            .ok_or_else(|| "truncated chunked body".to_string())?;
        let size_str = std::str::from_utf8(&data[..crlf])
            .map_err(|e| e.to_string())?
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        let size = usize::from_str_radix(size_str, 16).map_err(|e| e.to_string())?;
        data = &data[crlf + 2..];
        if size == 0 {
            break;
        }
        if data.len() < size {
            return Err("short chunk".to_string());
        }
        out.extend_from_slice(&data[..size]);
        data = &data[size..];
        if data.starts_with(b"\r\n") {
            data = &data[2..];
        }
    }
    Ok(out)
}

/// Locates the installed or bundled `nookdeck` CLI binary for start/stop/restart actions.
pub fn find_agent_binary(cfg: &AppConfig) -> Option<PathBuf> {
    if let Some(ref p) = cfg.agent_override {
        if p.is_file() {
            return Some(p.clone());
        }
    }
    let bin_name = if cfg!(windows) { "nookdeck.exe" } else { "nookdeck" };
    let in_home = cfg.home.join("bin").join(bin_name);
    if in_home.is_file() {
        return Some(in_home);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("agent").join(bin_name);
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let win_bin = PathBuf::from(local).join("Nookdeck").join("bin").join("nookdeck.exe");
            if win_bin.is_file() {
                return Some(win_bin);
            }
        }
    }
    Some(PathBuf::from(bin_name))
}

pub fn run_service_action(cfg: &AppConfig, action: &str) {
    let Some(bin) = find_agent_binary(cfg) else {
        return;
    };
    let mut cmd = Command::new(bin);
    cmd.args(["service", action]);
    if cfg.sandbox {
        cmd.env("NOOKDECK_HOME", &cfg.home);
        cmd.env("NOOKDECK_PORT", cfg.port.to_string());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd.status();
}

pub fn open_external(target: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(target).spawn();
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", target])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(target).spawn();
    }
}

pub fn open_folder(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    #[cfg(windows)]
    {
        let _ = Command::new("explorer.exe").arg(dir).spawn();
    }
    #[cfg(not(windows))]
    {
        if let Some(s) = dir.to_str() {
            open_external(s);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_and_chunked_http_responses() {
        let plain = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n[{\"online\":true}]";
        assert_eq!(parse_http_response(plain).unwrap(), "[{\"online\":true}]");

        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n7\r\n{\"pin\":\r\n9\r\n\"567614\"}\r\n0\r\n\r\n";
        assert_eq!(parse_http_response(chunked).unwrap(), "{\"pin\":\"567614\"}");

        let err = b"HTTP/1.1 403 Forbidden\r\n\r\nno";
        assert!(parse_http_response(err).is_err());
    }
}
