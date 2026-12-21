import SwiftUI
import NookdeckCore

@main
struct NookdeckApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        MenuBarExtra {
            MenuContent(model: model)
        } label: {
            Image(nsImage: MenuIcons.image(for: model.status))
        }
        Window(model.t("manage.title"), id: "manage") {
            ManageWindowView(model: model)
        }
        .defaultSize(width: 1240, height: 820)
        Window(model.t("pair.title"), id: "pair") {
            PairingView(model: model)
        }
        .windowResizability(.contentSize)
    }
}
