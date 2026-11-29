import SwiftUI

struct ContentView: View {
    @ObservedObject var store: GrooveStore

    var body: some View {
        ZStack {
            BrothBackground()
            VStack(spacing: 12) {
                header
                TransportView(store: store)
                StepGridView(store: store)
                PadGridView(store: store)
                    .frame(maxHeight: .infinity)
                    .layoutPriority(1)
                pageSwitch
                Group {
                    switch store.page {
                    case .pad: InspectorView(store: store)
                    case .fx: FXView(store: store)
                    case .plugins: PluginsView(store: store)
                    }
                }
                .frame(height: 176)
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 18).fill(Theme.panel))
                .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Theme.edge, lineWidth: 1))
            }
            .padding(.horizontal, 14)
            .padding(.top, 6)
            .padding(.bottom, 4)

            if let m = store.message {
                VStack {
                    Spacer()
                    Text(m)
                        .font(.system(size: 13, weight: .semibold))
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        .background(Capsule().fill(Color.black.opacity(0.85)))
                        .overlay(Capsule().strokeBorder(Theme.violet.opacity(0.6), lineWidth: 1))
                        .padding(.bottom, 200)
                }
                .transition(.opacity)
                .allowsHitTesting(false)
            }
        }
        .animation(.easeOut(duration: 0.2), value: store.message)
        .sheet(isPresented: Binding(
            get: { store.pickerSlot != nil },
            set: { if !$0 { store.pickerSlot = nil } })) {
            PluginPicker(store: store)
        }
        .sheet(item: $store.editor, onDismiss: { store.savePlugins() }) { ed in
            PluginEditorSheet(editor: ed) { store.editor = nil }
        }
    }

    private var header: some View {
        HStack {
            Text("SOUPGROOVE")
                .font(.system(size: 21, weight: .black, design: .rounded))
                .tracking(3)
                .foregroundStyle(Theme.titleGradient)
            Spacer()
            HStack(spacing: 6) {
                Button { store.mode = .play } label: { Chip(text: "PLAY", on: store.mode == .play, color: Theme.acid) }
                Button { store.mode = .sample } label: { Chip(text: "SAMPLE", on: store.mode == .sample, color: Theme.magenta) }
            }
            .buttonStyle(.plain)
        }
    }

    private var pageSwitch: some View {
        HStack(spacing: 6) {
            Button { store.page = .pad } label: { Chip(text: "PAD", on: store.page == .pad) }
            Button { store.page = .fx } label: { Chip(text: "FX", on: store.page == .fx, color: Theme.cyan) }
            Button { store.page = .plugins } label: { Chip(text: "PLUG-INS", on: store.page == .plugins, color: Theme.magenta) }
            Spacer()
        }
        .buttonStyle(.plain)
    }
}
