use crate::agent::AgentState;
use tao::window::Icon as WindowIcon;
use tray_icon::Icon as TrayIcon;

const APP_ICON_PNG: &[u8] = include_bytes!("../../shared/icons/app-512.png");

#[cfg(target_os = "macos")]
const TRAY_RUNNING_PNG: &[u8] =
    include_bytes!("../../shared/icons/macos/nookdeck-runningTemplate@2x.png");
#[cfg(target_os = "macos")]
const TRAY_STOPPED_PNG: &[u8] =
    include_bytes!("../../shared/icons/macos/nookdeck-stoppedTemplate@2x.png");

#[cfg(not(target_os = "macos"))]
const TRAY_RUNNING_PNG: &[u8] =
    include_bytes!("../../shared/icons/linux/tray-dark-running-48.png");
#[cfg(not(target_os = "macos"))]
const TRAY_STOPPED_PNG: &[u8] =
    include_bytes!("../../shared/icons/linux/tray-dark-stopped-48.png");

fn decode_rgba(bytes: &[u8]) -> Option<(Vec<u8>, u32, u32)> {
    let img = image::load_from_memory(bytes).ok()?.into_rgba8();
    let (w, h) = img.dimensions();
    Some((img.into_raw(), w, h))
}

pub fn tray_icon_for(state: AgentState) -> Option<TrayIcon> {
    let bytes = match state {
        AgentState::Running => TRAY_RUNNING_PNG,
        AgentState::Stopped => TRAY_STOPPED_PNG,
    };
    let (rgba, w, h) = decode_rgba(bytes)?;
    TrayIcon::from_rgba(rgba, w, h).ok()
}

pub fn window_icon() -> Option<WindowIcon> {
    let (rgba, w, h) = decode_rgba(APP_ICON_PNG)?;
    WindowIcon::from_rgba(rgba, w, h).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_icons_decode_cleanly() {
        assert!(decode_rgba(APP_ICON_PNG).is_some());
        assert!(decode_rgba(TRAY_RUNNING_PNG).is_some());
        assert!(decode_rgba(TRAY_STOPPED_PNG).is_some());
    }
}
