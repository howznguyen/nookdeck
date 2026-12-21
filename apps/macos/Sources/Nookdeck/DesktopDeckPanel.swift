import AppKit
import Combine
import WebKit
import NookdeckCore

/// Floating non-activating utility panel hosting the local web deck so clicking deck buttons
/// never steals keyboard focus from the user's active application.
@MainActor
final class DesktopDeckController: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    static let alwaysOnTopKey = "desktopDeckAlwaysOnTop"
    static let frameAutosaveName = "NookdeckDesktopDeck"

    private unowned let model: AppModel
    private var panel: NSPanel?
    private var webView: WKWebView?
    private var placeholderView: NSView?
    private var pinButton: NSButton?
    private var hasLoaded = false
    private var loadTask: Task<Void, Never>?
    private var statusCancellable: AnyCancellable?

    private(set) var isFloating: Bool {
        didSet {
            UserDefaults.standard.set(isFloating, forKey: Self.alwaysOnTopKey)
            applyFloatingLevel()
            pinButton?.state = isFloating ? .on : .off
        }
    }

    var isVisible: Bool {
        panel?.isVisible ?? false
    }

    init(model: AppModel) {
        self.model = model
        self.isFloating = UserDefaults.standard.object(forKey: Self.alwaysOnTopKey) as? Bool ?? true
        super.init()
        statusCancellable = model.$status.sink { [weak self] newStatus in
            Task { @MainActor [weak self] in
                self?.handleStatusChange(newStatus)
            }
        }
    }

    func toggle() {
        if isVisible {
            hide()
        } else {
            show()
        }
    }

    func show() {
        if NSApp.activationPolicy() == .prohibited {
            NSApp.setActivationPolicy(.accessory)
        }
        let panel = ensurePanel()
        updateReachabilityUI(for: model.status)
        panel.orderFrontRegardless()
        model.desktopDeckVisible = true
        if isReachable(model.status) && !hasLoaded {
            loadDeck()
        }
    }

    func hide() {
        panel?.orderOut(nil)
        model.desktopDeckVisible = false
    }

    // MARK: - Panel setup

    private func ensurePanel() -> NSPanel {
        if let existing = panel {
            return existing
        }

        let styleMask: NSWindow.StyleMask = [
            .titled,
            .closable,
            .resizable,
            .utilityWindow,
            .nonactivatingPanel,
        ]
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 680, height: 420),
            styleMask: styleMask,
            backing: .buffered,
            defer: false
        )
        panel.title = model.t("deck.title")
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.minSize = NSSize(width: 320, height: 220)
        panel.center()
        panel.setFrameAutosaveName(Self.frameAutosaveName)

        let container = buildContentView()
        panel.contentView = container

        self.panel = panel
        applyFloatingLevel()
        return panel
    }

    private func buildContentView() -> NSView {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 680, height: 420))

        // Compact top control strip with Always on top toggle and reload button
        let bar = NSVisualEffectView()
        bar.material = .headerView
        bar.blendingMode = .withinWindow
        bar.state = .active
        bar.translatesAutoresizingMaskIntoConstraints = false

        let reloadButton = NSButton(title: "", target: self, action: #selector(reloadClicked(_:)))
        reloadButton.image = NSImage(systemSymbolName: "arrow.clockwise", accessibilityDescription: model.t("manage.reload"))
        reloadButton.bezelStyle = .recessed
        reloadButton.isBordered = false
        reloadButton.toolTip = model.t("manage.reload")
        reloadButton.refusesFirstResponder = true
        reloadButton.translatesAutoresizingMaskIntoConstraints = false

        let pinCheck = NSButton(checkboxWithTitle: model.t("deck.pinOnTop"), target: self, action: #selector(toggleAlwaysOnTop(_:)))
        pinCheck.controlSize = .small
        pinCheck.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        pinCheck.state = isFloating ? .on : .off
        pinCheck.refusesFirstResponder = true
        pinCheck.translatesAutoresizingMaskIntoConstraints = false
        self.pinButton = pinCheck

        let separator = NSBox()
        separator.boxType = .separator
        separator.translatesAutoresizingMaskIntoConstraints = false

        bar.addSubview(reloadButton)
        bar.addSubview(pinCheck)

        // Persistent WKWebView so pairing cookies and localStorage survive restarts
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.preferences.isElementFullscreenEnabled = true

        let wv = WKWebView(frame: .zero, configuration: configuration)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.translatesAutoresizingMaskIntoConstraints = false
        self.webView = wv

        // Placeholder shown when agent is stopped or not installed
        let placeholder = buildPlaceholderView()
        placeholder.translatesAutoresizingMaskIntoConstraints = false
        placeholder.isHidden = true
        self.placeholderView = placeholder

        root.addSubview(bar)
        root.addSubview(separator)
        root.addSubview(wv)
        root.addSubview(placeholder)

        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: root.topAnchor),
            bar.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 28),

            reloadButton.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 10),
            reloadButton.centerYAnchor.constraint(equalTo: bar.centerYAnchor),

            pinCheck.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -10),
            pinCheck.centerYAnchor.constraint(equalTo: bar.centerYAnchor),

            separator.topAnchor.constraint(equalTo: bar.bottomAnchor),
            separator.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            separator.trailingAnchor.constraint(equalTo: root.trailingAnchor),

            wv.topAnchor.constraint(equalTo: separator.bottomAnchor),
            wv.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            wv.bottomAnchor.constraint(equalTo: root.bottomAnchor),

            placeholder.topAnchor.constraint(equalTo: separator.bottomAnchor),
            placeholder.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            placeholder.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            placeholder.bottomAnchor.constraint(equalTo: root.bottomAnchor),
        ])

        return root
    }

    private func buildPlaceholderView() -> NSView {
        let container = NSView()

        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false

        let label = NSTextField(labelWithString: model.t("deck.notRunning"))
        label.font = .systemFont(ofSize: 13)
        label.textColor = .secondaryLabelColor
        label.alignment = .center
        label.lineBreakMode = .byWordWrapping
        label.maximumNumberOfLines = 3

        let startButton = NSButton(title: model.t("menu.start"), target: self, action: #selector(startAgentClicked(_:)))
        startButton.bezelStyle = .rounded
        startButton.keyEquivalent = ""

        stack.addArrangedSubview(label)
        stack.addArrangedSubview(startButton)
        container.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: container.centerYAnchor),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: container.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: container.trailingAnchor, constant: -24),
        ])

        return container
    }

    // MARK: - Actions & state

    private func applyFloatingLevel() {
        guard let panel else { return }
        panel.isFloatingPanel = isFloating
        panel.level = isFloating ? .floating : .normal
    }

    private func isReachable(_ status: AgentStatus) -> Bool {
        status == .running || status == .needsPermission
    }

    private func isStopped(_ status: AgentStatus) -> Bool {
        status == .stopped || status == .notInstalled
    }

    private func updateReachabilityUI(for status: AgentStatus) {
        let showPlaceholder = isStopped(status)
        placeholderView?.isHidden = !showPlaceholder
        webView?.isHidden = showPlaceholder
    }

    private func handleStatusChange(_ status: AgentStatus) {
        updateReachabilityUI(for: status)
        if isStopped(status) {
            hasLoaded = false
            loadTask?.cancel()
            loadTask = nil
        } else if isReachable(status) && isVisible && !hasLoaded {
            loadDeck()
        }
    }

    private func loadDeck() {
        loadTask?.cancel()
        loadTask = Task { [weak self] in
            guard let self else { return }
            let pairing = try? await self.model.api.pairing(all: false)
            guard !Task.isCancelled, let webView = self.webView else { return }
            let url = self.model.config.deckURL(pin: pairing?.pin)
            webView.load(URLRequest(url: url))
            self.hasLoaded = true
        }
    }

    @objc private func toggleAlwaysOnTop(_ sender: NSButton) {
        isFloating = (sender.state == .on)
    }

    @objc private func reloadClicked(_ sender: NSButton) {
        guard isReachable(model.status) else { return }
        if hasLoaded, webView?.url != nil {
            webView?.reload()
        } else {
            loadDeck()
        }
    }

    @objc private func startAgentClicked(_ sender: NSButton) {
        Task { await model.startAgent() }
    }

    // MARK: - NSWindowDelegate

    func windowWillClose(_ notification: Notification) {
        model.desktopDeckVisible = false
    }

    // MARK: - WKNavigationDelegate & WKUIDelegate

    private static func isExternalBrowserURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        return scheme == "http" || scheme == "https" || scheme == "mailto"
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url,
           !model.config.isLocalAppURL(url),
           (navigationAction.navigationType == .linkActivated || navigationAction.targetFrame == nil),
           Self.isExternalBrowserURL(url) {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            if model.config.isLocalAppURL(url) {
                webView.load(navigationAction.request)
            } else if Self.isExternalBrowserURL(url) {
                NSWorkspace.shared.open(url)
            }
        }
        return nil
    }
}
