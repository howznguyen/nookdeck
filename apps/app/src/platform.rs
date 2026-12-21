use tao::window::Window;

/// Linux WebKitGTK DMA-BUF safeguard to prevent blank/black screens on NVIDIA or Wayland drivers.
pub fn init_platform_env() {
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            // Safe fallback on Linux desktop sessions; user can still override via env.
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
}

/// Applies platform-specific floating deck flags so clicking buttons on the Desktop Deck
/// stays on top and avoids disrupting the user's active app window.
pub fn configure_floating_deck(window: &Window) {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
        use tao::platform::macos::WindowExtMacOS;

        let ptr = window.ns_window() as *const NSWindow;
        if let Some(ns_window) = unsafe { ptr.as_ref() } {
            ns_window.setHidesOnDeactivate(false);
            ns_window.setCollectionBehavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary,
            );
        }
    }

    #[cfg(windows)]
    {
        use tao::platform::windows::WindowExtWindows;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        };

        let hwnd = window.hwnd() as isize;
        if hwnd != 0 {
            unsafe {
                let ex = GetWindowLongPtrW(hwnd as _, GWL_EXSTYLE);
                let next = ex | (WS_EX_NOACTIVATE as isize) | (WS_EX_TOOLWINDOW as isize);
                SetWindowLongPtrW(hwnd as _, GWL_EXSTYLE, next);
            }
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = window;
    }
}

/// Brings a window reliably to the foreground across macOS accessory/LSUIElement apps and Windows/Linux.
pub fn focus_window(window: &Window) {
    window.set_visible(true);
    window.set_minimized(false);
    window.set_focus();

    #[cfg(target_os = "macos")]
    {
        use objc2::MainThreadMarker;
        use objc2_app_kit::{NSApplication, NSWindow};
        use tao::platform::macos::WindowExtMacOS;

        if let Some(mtm) = MainThreadMarker::new() {
            let app = NSApplication::sharedApplication(mtm);
            #[allow(deprecated)]
            app.activateIgnoringOtherApps(true);
        }
        let ptr = window.ns_window() as *const NSWindow;
        if let Some(ns_window) = unsafe { ptr.as_ref() } {
            ns_window.orderFrontRegardless();
        }
    }
}
