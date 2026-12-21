# Nookdeck Rust Desktop App (`apps/app`)

Unified native desktop wrapper for **macOS**, **Windows**, and **Linux**, built in Rust with `tao` + `wry` + `tray-icon`:

- **System WebView (zero Electron bloat):** `WKWebView` on macOS, `WebView2` on Windows, `WebKitGTK` on Linux.
- **Native Manage Window (`1240 x 820`):** persistent profile (`<home>/app-webview`), external links routed to your default browser, closing hides the window while keeping the tray app and background agent running.
- **Floating Desktop Deck (`680 x 420`):** always-on-top toggleable from the tray menu, auto-paired once via local loopback PIN (`GET 127.0.0.1:<port>/api/pairing`), with macOS all-spaces support and Windows `WS_EX_NOACTIVATE` so clicking deck buttons never steals focus from active apps.
- **Shared localization & icons:** embeds `apps/shared/strings.json` (`en`, `vi`, `zh`, `fr`, `pt`) and `apps/shared/icons/` directly at compile time.

## Development & Build

```sh
cd apps/app
cargo test
cargo build --release
```

Run in sandbox mode against a dev agent (never touches `~/.nookdeck`):

```sh
NOOKDECK_HOME=/tmp/nookdeck-dev NOOKDECK_PORT=7455 cargo run
```

Flags and environment variables:
- `--background` / `NOOKDECK_START_HIDDEN=1`: start quietly in the tray without opening Manage.
- `--deck` / `NOOKDECK_OPEN_DECK=1`: also open the Floating Desktop Deck on startup.
- `NOOKDECK_LANG=vi|en|zh|fr|pt`: override UI language.
