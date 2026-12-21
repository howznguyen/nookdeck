use std::env;
use std::path::PathBuf;

pub const DEFAULT_PORT: u16 = 7420;
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppConfig {
    pub home: PathBuf,
    pub port: u16,
    pub sandbox: bool,
    pub open_on_launch: bool,
    pub open_deck_on_launch: bool,
    pub agent_override: Option<PathBuf>,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let env_map: Vec<(String, String)> = env::vars().collect();
        let args: Vec<String> = env::args().collect();
        let user_home = detect_user_home();
        Self::from_parts(&env_map, &args, user_home)
    }

    pub fn from_parts(
        env_vars: &[(String, String)],
        args: &[String],
        user_home: PathBuf,
    ) -> Self {
        let get = |key: &str| -> Option<String> {
            env_vars
                .iter()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };

        let home_override = get("NOOKDECK_HOME");
        let port_override = get("NOOKDECK_PORT")
            .and_then(|s| s.parse::<u16>().ok())
            .filter(|&p| p > 0);
        let sandbox = home_override.is_some() || port_override.is_some();

        let home = home_override
            .map(PathBuf::from)
            .unwrap_or_else(|| user_home.join(".nookdeck"));
        let port = port_override.unwrap_or(DEFAULT_PORT);

        let start_hidden = args.iter().any(|a| a == "--background" || a == "--hidden")
            || get("NOOKDECK_START_HIDDEN").as_deref() == Some("1");
        let open_on_launch = if start_hidden {
            false
        } else {
            get("NOOKDECK_OPEN_ON_LAUNCH").as_deref() != Some("0")
        };
        let open_deck_on_launch = args.iter().any(|a| a == "--deck")
            || get("NOOKDECK_OPEN_DECK").as_deref() == Some("1");
        let agent_override = get("NOOKDECK_APP_AGENT").map(PathBuf::from);

        Self {
            home,
            port,
            sandbox,
            open_on_launch,
            open_deck_on_launch,
            agent_override,
        }
    }

    pub fn manage_url(&self) -> String {
        format!("http://localhost:{}/manage/", self.port)
    }

    pub fn devices_url(&self) -> String {
        format!("http://localhost:{}/manage/#devices", self.port)
    }

    pub fn deck_url(&self, pin: Option<&str>) -> String {
        match pin.map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) => {
                let encoded = percent_encode_query(p);
                format!("http://localhost:{}/?pin={}&desktop=1", self.port, encoded)
            }
            None => format!("http://localhost:{}/?desktop=1", self.port),
        }
    }

    pub fn logs_dir(&self) -> PathBuf {
        self.home.join("logs")
    }

    pub fn webview_data_dir(&self) -> PathBuf {
        self.home.join("app-webview")
    }

    /// Returns true only for http/https URLs pointing at localhost or 127.0.0.1 on this agent's port.
    pub fn is_local_app_url(&self, raw: &str) -> bool {
        let rest = if let Some(r) = raw.strip_prefix("http://") {
            r
        } else if let Some(r) = raw.strip_prefix("https://") {
            r
        } else {
            return false;
        };
        let authority = rest.split(&['/', '?', '#'][..]).next().unwrap_or("");
        let (host, port_str) = match authority.rsplit_once(':') {
            Some((h, p)) => (h, p),
            None => return false,
        };
        if !(host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1") {
            return false;
        }
        port_str.parse::<u16>().ok() == Some(self.port)
    }
}

fn detect_user_home() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(p) = env::var("USERPROFILE") {
            if !p.is_empty() {
                return PathBuf::from(p);
            }
        }
    }
    if let Ok(p) = env::var("HOME") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    PathBuf::from(".")
}

fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_and_sandbox() {
        let cfg = AppConfig::from_parts(&[], &[], PathBuf::from("/Users/test"));
        assert_eq!(cfg.port, 7420);
        assert_eq!(cfg.home, PathBuf::from("/Users/test/.nookdeck"));
        assert!(!cfg.sandbox);
        assert!(cfg.open_on_launch);

        let sb = AppConfig::from_parts(
            &[
                ("NOOKDECK_HOME".into(), "/tmp/nd-dev".into()),
                ("NOOKDECK_PORT".into(), "7455".into()),
                ("NOOKDECK_START_HIDDEN".into(), "1".into()),
            ],
            &[],
            PathBuf::from("/Users/test"),
        );
        assert_eq!(sb.port, 7455);
        assert_eq!(sb.home, PathBuf::from("/tmp/nd-dev"));
        assert!(sb.sandbox);
        assert!(!sb.open_on_launch);
    }

    #[test]
    fn urls_and_local_guard() {
        let cfg = AppConfig::from_parts(
            &[("NOOKDECK_PORT".into(), "7455".into())],
            &[],
            PathBuf::from("/Users/test"),
        );
        assert_eq!(cfg.manage_url(), "http://localhost:7455/manage/");
        assert_eq!(cfg.deck_url(None), "http://localhost:7455/?desktop=1");
        assert_eq!(cfg.deck_url(Some("  ")), "http://localhost:7455/?desktop=1");
        assert_eq!(
            cfg.deck_url(Some("567614")),
            "http://localhost:7455/?pin=567614&desktop=1"
        );
        assert!(cfg.is_local_app_url("http://localhost:7455/manage/#theme"));
        assert!(cfg.is_local_app_url("http://127.0.0.1:7455/?desktop=1"));
        assert!(!cfg.is_local_app_url("http://localhost:7420/manage/"));
        assert!(!cfg.is_local_app_url("https://nookdeck.app"));
        assert!(!cfg.is_local_app_url("https://github.com/howznguyen/nookdeck"));
    }
}
