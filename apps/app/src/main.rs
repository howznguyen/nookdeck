#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent;
mod config;
mod i18n;
mod icons;
mod platform;

use agent::{fetch_pairing_pin, open_external, open_folder, poll_agent, run_service_action, AgentState, PollSnapshot};
use config::{AppConfig, APP_VERSION};
use i18n::{Lang, Strings};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::{Window, WindowBuilder, WindowId};
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem, Submenu};
use tray_icon::TrayIconBuilder;
use wry::{WebContext, WebView, WebViewBuilder};

#[derive(Debug)]
enum AppEvent {
    Poll(PollSnapshot),
    Menu(MenuId),
    DeckPinLoaded(Option<String>),
}

struct ManagedSurface {
    window: Window,
    webview: WebView,
    loaded: bool,
}

fn main() {
    platform::init_platform_env();

    let cfg = AppConfig::from_env();
    let strings = Strings::load(Lang::detect());
    let _ = std::fs::create_dir_all(cfg.webview_data_dir());

    #[cfg(target_os = "macos")]
    let event_loop = {
        use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
        let mut el = EventLoopBuilder::<AppEvent>::with_user_event().build();
        el.set_activation_policy(ActivationPolicy::Accessory);
        el
    };
    #[cfg(not(target_os = "macos"))]
    let event_loop = EventLoopBuilder::<AppEvent>::with_user_event().build();

    let proxy = event_loop.create_proxy();

    // Forward tray menu events directly into the tao event loop
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |ev: MenuEvent| {
        let _ = menu_proxy.send_event(AppEvent::Menu(ev.id));
    })));

    // Build native tray menu
    let menu = Menu::new();
    let m_status = MenuItem::with_id("status", strings.t("status.stopped"), false, None);
    let m_phones = MenuItem::with_id("phones", strings.phones(0), false, None);
    let m_open_app = MenuItem::with_id("open_app", strings.t("menu.openApp"), true, None);
    let m_deck = MenuItem::with_id("toggle_deck", strings.t("menu.desktopDeck"), true, None);
    let m_deck_pin = CheckMenuItem::with_id("deck_pin", strings.t("deck.pinOnTop"), true, true, None);
    let m_pair = MenuItem::with_id("pair", strings.t("menu.pair"), true, None);
    let m_start = MenuItem::with_id("start", strings.t("menu.start"), true, None);
    let m_restart = MenuItem::with_id("restart", strings.t("menu.restart"), true, None);
    let m_stop = MenuItem::with_id("stop", strings.t("menu.stop"), true, None);

    let m_help = Submenu::new(strings.t("menu.help"), true);
    let m_browser = MenuItem::with_id("open_browser", strings.t("menu.openBrowser"), true, None);
    let m_logs = MenuItem::with_id("open_logs", strings.t("menu.help.logs"), true, None);
    let m_docs = MenuItem::with_id("open_docs", strings.t("menu.help.docs"), true, None);
    let m_site = MenuItem::with_id("open_site", strings.t("menu.help.website"), true, None);
    let _ = m_help.append_items(&[&m_browser, &m_logs, &m_docs, &m_site]);

    let m_star = MenuItem::with_id("star", strings.t("menu.star"), true, None);
    let m_kofi = MenuItem::with_id("kofi", strings.t("menu.kofi"), true, None);
    let m_version = MenuItem::with_id(
        "version",
        strings.fmt("menu.version", &[("version", APP_VERSION)]),
        false,
        None,
    );
    let m_quit = MenuItem::with_id("quit", strings.t("menu.quit"), true, None);

    let _ = menu.append_items(&[
        &m_status,
        &m_phones,
        &PredefinedMenuItem::separator(),
        &m_open_app,
        &m_deck,
        &m_deck_pin,
        &m_pair,
        &PredefinedMenuItem::separator(),
        &m_start,
        &m_restart,
        &m_stop,
        &PredefinedMenuItem::separator(),
        &m_help,
        &m_star,
        &m_kofi,
        &PredefinedMenuItem::separator(),
        &m_version,
        &m_quit,
    ]);

    let mut tray_builder = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip(strings.t("tray.tooltip.stopped"));
    if let Some(icon) = icons::tray_icon_for(AgentState::Stopped) {
        #[cfg(target_os = "macos")]
        {
            tray_builder = tray_builder.with_icon_templated(icon);
        }
        #[cfg(not(target_os = "macos"))]
        {
            tray_builder = tray_builder.with_icon(icon);
        }
    }
    let tray = tray_builder.build().ok();

    // Shared persistent WebContext (cookies, themes, and paired deck token survive restarts)
    let mut web_context = WebContext::new(Some(cfg.webview_data_dir()));

    let mut manage: Option<ManagedSurface> = None;
    let mut deck: Option<ManagedSurface> = None;
    let mut deck_always_on_top = true;
    let mut deck_visible = false;
    let mut last_state = AgentState::Stopped;
    let pending_deck_pin = Arc::new(Mutex::new(false));

    // Background polling thread (every 5 seconds, loopback only)
    let poll_cfg = cfg.clone();
    let poll_proxy = proxy.clone();
    thread::spawn(move || loop {
        let snap = poll_agent(&poll_cfg);
        let _ = poll_proxy.send_event(AppEvent::Poll(snap));
        thread::sleep(Duration::from_secs(5));
    });

    if cfg.open_on_launch {
        manage = create_manage_window(&event_loop, &mut web_context, &cfg, &strings, None);
    }
    if cfg.open_deck_on_launch {
        request_show_deck(
            &event_loop,
            &mut web_context,
            &cfg,
            &strings,
            &mut deck,
            deck_always_on_top,
            &pending_deck_pin,
            &proxy,
        );
        deck_visible = true;
        m_deck.set_text(strings.t("menu.hideDesktopDeck"));
    }

    event_loop.run(move |event, target, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::UserEvent(AppEvent::Poll(snap)) => {
                let changed = snap.state != last_state;
                last_state = snap.state;
                let running = snap.state == AgentState::Running;

                m_status.set_text(strings.t(if running {
                    "status.running"
                } else {
                    "status.stopped"
                }));
                m_phones.set_text(strings.phones(snap.online_phones));
                m_start.set_enabled(!running);
                m_restart.set_enabled(running);
                m_stop.set_enabled(running);

                if changed {
                    if let Some(ref t) = tray {
                        let _ = t.set_tooltip(Some(strings.t(if running {
                            "tray.tooltip.running"
                        } else {
                            "tray.tooltip.stopped"
                        })));
                        if let Some(ic) = icons::tray_icon_for(snap.state) {
                            let _ = t.set_icon(Some(ic));
                        }
                    }
                    // Auto-reload Manage if it opened while the agent was still booting
                    if running {
                        if let Some(ref mut m) = manage {
                            if !m.loaded {
                                let _ = m.webview.load_url(&cfg.manage_url());
                                m.loaded = true;
                            }
                        }
                    }
                }
            }

            Event::UserEvent(AppEvent::DeckPinLoaded(pin)) => {
                if let Ok(mut guard) = pending_deck_pin.lock() {
                    *guard = false;
                }
                if let Some(ref mut d) = deck {
                    if !d.loaded {
                        let url = cfg.deck_url(pin.as_deref());
                        let _ = d.webview.load_url(&url);
                        d.loaded = true;
                    }
                }
            }

            Event::UserEvent(AppEvent::Menu(id)) => match id.as_ref() {
                "open_app" => {
                    if let Some(ref m) = manage {
                        platform::focus_window(&m.window);
                    } else {
                        manage = create_manage_window(target, &mut web_context, &cfg, &strings, None);
                    }
                }
                "pair" => {
                    let devices_url = cfg.devices_url();
                    if let Some(ref m) = manage {
                        let _ = m.webview.load_url(&devices_url);
                        platform::focus_window(&m.window);
                    } else {
                        manage = create_manage_window(
                            target,
                            &mut web_context,
                            &cfg,
                            &strings,
                            Some(&devices_url),
                        );
                    }
                }
                "toggle_deck" => {
                    if deck_visible {
                        if let Some(ref d) = deck {
                            d.window.set_visible(false);
                        }
                        deck_visible = false;
                        m_deck.set_text(strings.t("menu.desktopDeck"));
                    } else {
                        request_show_deck(
                            target,
                            &mut web_context,
                            &cfg,
                            &strings,
                            &mut deck,
                            deck_always_on_top,
                            &pending_deck_pin,
                            &proxy,
                        );
                        deck_visible = true;
                        m_deck.set_text(strings.t("menu.hideDesktopDeck"));
                    }
                }
                "deck_pin" => {
                    deck_always_on_top = m_deck_pin.is_checked();
                    if let Some(ref d) = deck {
                        d.window.set_always_on_top(deck_always_on_top);
                    }
                }
                "start" => spawn_service_action(cfg.clone(), proxy.clone(), "start"),
                "restart" => spawn_service_action(cfg.clone(), proxy.clone(), "restart"),
                "stop" => spawn_service_action(cfg.clone(), proxy.clone(), "stop"),
                "open_browser" => open_external(&cfg.manage_url()),
                "open_logs" => open_folder(&cfg.logs_dir()),
                "open_docs" => open_external("https://nookdeck.app/docs"),
                "open_site" => open_external("https://nookdeck.app"),
                "star" => open_external("https://github.com/howznguyen/nookdeck"),
                "kofi" => open_external("https://ko-fi.com/howznguyen"),
                "quit" => *control_flow = ControlFlow::Exit,
                _ => {}
            },

            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                // Closing a window hides it so the tray app and background agent keep running
                if is_window_id(&manage, window_id) {
                    if let Some(ref m) = manage {
                        m.window.set_visible(false);
                    }
                } else if is_window_id(&deck, window_id) {
                    if let Some(ref d) = deck {
                        d.window.set_visible(false);
                    }
                    deck_visible = false;
                    m_deck.set_text(strings.t("menu.desktopDeck"));
                }
            }

            _ => {}
        }
    });
}

fn is_window_id(surface: &Option<ManagedSurface>, id: WindowId) -> bool {
    surface.as_ref().map(|s| s.window.id() == id).unwrap_or(false)
}

fn spawn_service_action(cfg: AppConfig, proxy: EventLoopProxy<AppEvent>, action: &'static str) {
    thread::spawn(move || {
        run_service_action(&cfg, action);
        thread::sleep(Duration::from_millis(700));
        let snap = poll_agent(&cfg);
        let _ = proxy.send_event(AppEvent::Poll(snap));
    });
}

fn create_manage_window(
    target: &tao::event_loop::EventLoopWindowTarget<AppEvent>,
    web_context: &mut WebContext,
    cfg: &AppConfig,
    strings: &Strings,
    initial_url: Option<&str>,
) -> Option<ManagedSurface> {
    let mut wb = WindowBuilder::new()
        .with_title(strings.t("manage.title"))
        .with_inner_size(LogicalSize::new(1240.0, 820.0))
        .with_min_inner_size(LogicalSize::new(920.0, 620.0));
    if let Some(ic) = icons::window_icon() {
        wb = wb.with_window_icon(Some(ic));
    }
    let window = wb.build(target).ok()?;

    let url = initial_url
        .map(str::to_string)
        .unwrap_or_else(|| cfg.manage_url());
    let nav_cfg = cfg.clone();
    let new_win_cfg = cfg.clone();

    let webview = build_webview(&window, web_context, &url, nav_cfg, new_win_cfg).ok()?;
    platform::focus_window(&window);

    Some(ManagedSurface {
        window,
        webview,
        loaded: true,
    })
}

#[allow(clippy::too_many_arguments)]
fn request_show_deck(
    target: &tao::event_loop::EventLoopWindowTarget<AppEvent>,
    web_context: &mut WebContext,
    cfg: &AppConfig,
    strings: &Strings,
    deck: &mut Option<ManagedSurface>,
    always_on_top: bool,
    pending_pin: &Arc<Mutex<bool>>,
    proxy: &EventLoopProxy<AppEvent>,
) {
    if let Some(ref d) = deck {
        d.window.set_always_on_top(always_on_top);
        d.window.set_visible(true);
        d.window.set_minimized(false);
        return;
    }

    let mut wb = WindowBuilder::new()
        .with_title(strings.t("deck.title"))
        .with_inner_size(LogicalSize::new(680.0, 420.0))
        .with_min_inner_size(LogicalSize::new(320.0, 220.0))
        .with_always_on_top(always_on_top);
    if let Some(ic) = icons::window_icon() {
        wb = wb.with_window_icon(Some(ic));
    }
    let Ok(window) = wb.build(target) else {
        return;
    };
    platform::configure_floating_deck(&window);

    let nav_cfg = cfg.clone();
    let new_win_cfg = cfg.clone();
    let Ok(webview) = build_webview(&window, web_context, "about:blank", nav_cfg, new_win_cfg) else {
        return;
    };

    *deck = Some(ManagedSurface {
        window,
        webview,
        loaded: false,
    });

    // Fetch local PIN off the UI thread so the Floating Desktop Deck pairs automatically once
    let should_fetch = pending_pin
        .lock()
        .map(|mut g| {
            if *g {
                false
            } else {
                *g = true;
                true
            }
        })
        .unwrap_or(false);
    if should_fetch {
        let cfg_clone = cfg.clone();
        let proxy_clone = proxy.clone();
        thread::spawn(move || {
            let pin = fetch_pairing_pin(&cfg_clone);
            let _ = proxy_clone.send_event(AppEvent::DeckPinLoaded(pin));
        });
    }
}

fn build_webview(
    window: &Window,
    web_context: &mut WebContext,
    url: &str,
    nav_cfg: AppConfig,
    new_win_cfg: AppConfig,
) -> wry::Result<WebView> {
    let builder = WebViewBuilder::new_with_web_context(web_context)
        .with_url(url)
        .with_navigation_handler(move |target_url| {
            if target_url == "about:blank" || nav_cfg.is_local_app_url(&target_url) {
                true
            } else {
                if target_url.starts_with("http://") || target_url.starts_with("https://") {
                    open_external(&target_url);
                }
                false
            }
        })
        .with_new_window_req_handler(move |target_url, _| {
            if new_win_cfg.is_local_app_url(&target_url) {
                wry::NewWindowResponse::Allow
            } else {
                if target_url.starts_with("http://") || target_url.starts_with("https://") {
                    open_external(&target_url);
                }
                wry::NewWindowResponse::Deny
            }
        });

    #[cfg(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    ))]
    {
        builder.build(window)
    }
    #[cfg(not(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    )))]
    {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        let vbox = window.default_vbox().expect("GTK vbox");
        builder.build_gtk(vbox)
    }
}
