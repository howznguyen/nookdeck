import AppKit
import SwiftUI
import WebKit
import NookdeckCore

@MainActor
final class ManageWebController: NSObject, ObservableObject {
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var isLoading = false
    @Published var currentURL: URL?

    private weak var webView: WKWebView?
    private var pendingURL: URL?
    private var observations: [NSKeyValueObservation] = []

    func attach(_ webView: WKWebView) {
        self.webView = webView
        observations = [
            webView.observe(\.canGoBack, options: [.initial, .new]) { [weak self] wv, _ in
                let value = wv.canGoBack
                Task { @MainActor in self?.canGoBack = value }
            },
            webView.observe(\.canGoForward, options: [.initial, .new]) { [weak self] wv, _ in
                let value = wv.canGoForward
                Task { @MainActor in self?.canGoForward = value }
            },
            webView.observe(\.isLoading, options: [.initial, .new]) { [weak self] wv, _ in
                let value = wv.isLoading
                Task { @MainActor in self?.isLoading = value }
            },
            webView.observe(\.url, options: [.initial, .new]) { [weak self] wv, _ in
                let value = wv.url
                Task { @MainActor in self?.currentURL = value }
            },
        ]
        if let pending = pendingURL {
            pendingURL = nil
            webView.load(URLRequest(url: pending))
        }
    }

    func detach() {
        observations.removeAll()
        webView = nil
        canGoBack = false
        canGoForward = false
        isLoading = false
        currentURL = nil
    }

    func goBack() {
        webView?.goBack()
    }

    func goForward() {
        webView?.goForward()
    }

    func reload() {
        if webView?.url != nil {
            webView?.reload()
        } else if let pending = pendingURL {
            load(pending)
        }
    }

    func load(_ url: URL) {
        if let webView {
            webView.load(URLRequest(url: url))
        } else {
            pendingURL = url
        }
    }
}

struct ManageWebView: NSViewRepresentable {
    let controller: ManageWebController
    let config: AppConfig
    let okTitle: String
    let cancelTitle: String

    func makeCoordinator() -> Coordinator {
        Coordinator(config: config, okTitle: okTitle, cancelTitle: cancelTitle)
    }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.preferences.isElementFullscreenEnabled = true

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        controller.attach(webView)
        return webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {
        context.coordinator.config = config
        context.coordinator.okTitle = okTitle
        context.coordinator.cancelTitle = cancelTitle
    }

    static func dismantleNSView(_ nsView: WKWebView, coordinator: Coordinator) {
        nsView.navigationDelegate = nil
        nsView.uiDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var config: AppConfig
        var okTitle: String
        var cancelTitle: String

        init(config: AppConfig, okTitle: String, cancelTitle: String) {
            self.config = config
            self.okTitle = okTitle
            self.cancelTitle = cancelTitle
        }

        private static func isExternalBrowserURL(_ url: URL) -> Bool {
            guard let scheme = url.scheme?.lowercased() else { return false }
            return scheme == "http" || scheme == "https" || scheme == "mailto"
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if let url = navigationAction.request.url,
               !config.isLocalAppURL(url),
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
                if config.isLocalAppURL(url) {
                    webView.load(navigationAction.request)
                } else if Self.isExternalBrowserURL(url) {
                    NSWorkspace.shared.open(url)
                }
            }
            return nil
        }

        func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
            let panel = NSOpenPanel()
            panel.canChooseFiles = true
            panel.canChooseDirectories = parameters.allowsDirectories
            panel.allowsMultipleSelection = parameters.allowsMultipleSelection
            if let window = webView.window {
                panel.beginSheetModal(for: window) { response in
                    completionHandler(response == .OK ? panel.urls : nil)
                }
            } else {
                let response = panel.runModal()
                completionHandler(response == .OK ? panel.urls : nil)
            }
        }

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            let alert = NSAlert()
            alert.messageText = message
            alert.addButton(withTitle: okTitle)
            if let window = webView.window {
                alert.beginSheetModal(for: window) { _ in completionHandler() }
            } else {
                alert.runModal()
                completionHandler()
            }
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            let alert = NSAlert()
            alert.messageText = message
            alert.addButton(withTitle: okTitle)
            alert.addButton(withTitle: cancelTitle)
            if let window = webView.window {
                alert.beginSheetModal(for: window) { response in
                    completionHandler(response == .alertFirstButtonReturn)
                }
            } else {
                let response = alert.runModal()
                completionHandler(response == .alertFirstButtonReturn)
            }
        }

        func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
            let alert = NSAlert()
            alert.messageText = prompt
            alert.addButton(withTitle: okTitle)
            alert.addButton(withTitle: cancelTitle)
            let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
            field.stringValue = defaultText ?? ""
            alert.accessoryView = field
            if let window = webView.window {
                alert.beginSheetModal(for: window) { response in
                    completionHandler(response == .alertFirstButtonReturn ? field.stringValue : nil)
                }
            } else {
                let response = alert.runModal()
                completionHandler(response == .alertFirstButtonReturn ? field.stringValue : nil)
            }
        }
    }
}

struct ManageWindowView: View {
    @ObservedObject var model: AppModel
    @StateObject private var controller = ManageWebController()
    @State private var hasLoadedManage = false

    private var isReachable: Bool {
        model.status == .running || model.status == .needsPermission
    }

    private var isStopped: Bool {
        model.status == .stopped || model.status == .notInstalled
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button {
                    controller.goBack()
                } label: {
                    Image(systemName: "chevron.left")
                }
                .buttonStyle(.borderless)
                .help(model.t("manage.back"))
                .disabled(!controller.canGoBack)
                .keyboardShortcut("[", modifiers: .command)

                Button {
                    controller.goForward()
                } label: {
                    Image(systemName: "chevron.right")
                }
                .buttonStyle(.borderless)
                .help(model.t("manage.forward"))
                .disabled(!controller.canGoForward)
                .keyboardShortcut("]", modifiers: .command)

                Button {
                    if controller.currentURL != nil {
                        controller.reload()
                    } else {
                        controller.load(model.config.manageURL)
                        hasLoadedManage = true
                    }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .buttonStyle(.borderless)
                .help(model.t("manage.reload"))
                .disabled(!isReachable)
                .keyboardShortcut("r", modifiers: .command)

                Spacer()

                if controller.isLoading && isReachable {
                    ProgressView()
                        .controlSize(.small)
                }

                Button {
                    model.openManageInBrowser(url: controller.currentURL)
                } label: {
                    Label(model.t("manage.openBrowser"), systemImage: "safari")
                        .font(.callout)
                }
                .buttonStyle(.borderless)
                .help(model.t("manage.openBrowser"))
                .disabled(!isReachable)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(.bar)

            Divider()

            Group {
                if isStopped {
                    stoppedPlaceholder
                } else if !isReachable && !hasLoadedManage {
                    loadingPlaceholder
                } else {
                    ManageWebView(
                        controller: controller,
                        config: model.config,
                        okTitle: model.t("common.ok"),
                        cancelTitle: model.t("common.cancel")
                    )
                }
            }
        }
        .frame(minWidth: 920, minHeight: 620)
        .onAppear {
            if isReachable && !hasLoadedManage {
                controller.load(model.config.manageURL)
                hasLoadedManage = true
            }
        }
        .onChange(of: model.status) { newStatus in
            if newStatus == .running || newStatus == .needsPermission {
                if !hasLoadedManage {
                    controller.load(model.config.manageURL)
                    hasLoadedManage = true
                }
            } else if newStatus == .stopped || newStatus == .notInstalled {
                hasLoadedManage = false
                controller.detach()
            }
        }
    }

    private var stoppedPlaceholder: some View {
        VStack(spacing: 14) {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .interpolation(.high)
                .frame(width: 64, height: 64)
            Text(model.t("status.stopped"))
                .font(.title3.weight(.semibold))
            if let error = model.error {
                Text(error)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 380)
            }
            if let busy = model.busy {
                ProgressView(model.t(busy))
                    .controlSize(.small)
            } else {
                Button(model.t("menu.start")) {
                    Task { await model.startAgent() }
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var loadingPlaceholder: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text(model.busy.map { model.t($0) } ?? model.t("status.settingUp"))
                .font(.callout)
                .foregroundStyle(.secondary)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Native AppKit window controller hosting ManageWindowView so opening Manage from the menu bar
/// always brings the window reliably to the front across macOS versions (even in LSUIElement apps).
@MainActor
final class ManageWindowController: NSObject, NSWindowDelegate {
    static let frameAutosaveName = "NookdeckManageWindow"

    private unowned let model: AppModel
    private var window: NSWindow?

    init(model: AppModel) {
        self.model = model
        super.init()
    }

    func show() {
        if NSApp.activationPolicy() == .prohibited {
            NSApp.setActivationPolicy(.accessory)
        }
        let win = ensureWindow()
        NSApp.activate(ignoringOtherApps: true)
        win.makeKeyAndOrderFront(nil)
        win.orderFrontRegardless()
    }

    private func ensureWindow() -> NSWindow {
        if let existing = window {
            return existing
        }
        let host = NSHostingController(rootView: ManageWindowView(model: model))
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = model.t("manage.title")
        win.contentViewController = host
        win.minSize = NSSize(width: 920, height: 620)
        win.isReleasedWhenClosed = false
        win.delegate = self
        win.center()
        win.setFrameAutosaveName(Self.frameAutosaveName)
        self.window = win
        return win
    }
}
