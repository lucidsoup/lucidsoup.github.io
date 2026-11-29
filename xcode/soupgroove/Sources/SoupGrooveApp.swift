import SwiftUI

@main
struct SoupGrooveApp: App {
    /// Unit tests launch the app as their host. They get no audio session.
    @StateObject private var store = GrooveStore(
        audioEnabled: ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil)

    var body: some Scene {
        WindowGroup {
            ContentView(store: store)
                .preferredColorScheme(.dark)
                .statusBarHidden()
        }
    }
}
