import SwiftUI
import UIKit

/// The PLUG-INS page: two AUv3 effect slots after the built-in FX.
struct PluginsView: View {
    @ObservedObject var store: GrooveStore

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(0..<AudioEngine.pluginSlots, id: \.self) { slot in
                HStack(spacing: 8) {
                    Text("\(slot + 1)")
                        .font(.system(size: 14, weight: .black, design: .monospaced))
                        .foregroundStyle(Theme.magenta)
                        .frame(width: 18)
                    if let s = store.slots[slot] {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(s.name).font(.system(size: 13, weight: .bold)).lineLimit(1)
                            if !s.maker.isEmpty {
                                Text(s.maker).font(Theme.tiny).foregroundStyle(Theme.dim).lineLimit(1)
                            }
                        }
                        Spacer(minLength: 4)
                        Button { store.openPlugin(slot: slot) } label: { Chip(text: "EDIT") }
                        Button { store.toggleBypass(slot: slot) } label: {
                            Chip(text: s.bypass ? "OFF" : "ON", on: !s.bypass, color: Theme.acid)
                        }
                        Button { store.removePlugin(slot: slot) } label: {
                            Image(systemName: "xmark").font(.system(size: 12, weight: .bold))
                                .foregroundStyle(Theme.dim).frame(width: 28, height: 28)
                        }
                    } else {
                        Button { store.pickerSlot = slot } label: { Chip(text: "+ ADD AUv3 EFFECT") }
                        Spacer()
                    }
                }
                .padding(.vertical, 6).padding(.horizontal, 8)
                .background(RoundedRectangle(cornerRadius: 12).fill(Color.white.opacity(0.03)))
            }
            Text("Pads → built-in FX → slot 1 → slot 2 → out. Plugin settings are saved with the app.")
                .font(.system(size: 11))
                .foregroundStyle(Theme.dim)
            Spacer(minLength: 0)
        }
        .buttonStyle(.plain)
    }
}

/// The list of AUv3 effects on the device.
struct PluginPicker: View {
    @ObservedObject var store: GrooveStore
    @State private var plugins: [AudioEngine.PluginInfo] = []
    @State private var loaded = false

    var body: some View {
        NavigationStack {
            Group {
                if loaded && plugins.isEmpty {
                    Text("No AUv3 effects found.\nInstall one from the App Store, then open this list again.")
                        .multilineTextAlignment(.center)
                        .foregroundStyle(Theme.dim)
                        .padding()
                } else {
                    List(plugins) { p in
                        Button {
                            if let slot = store.pickerSlot { store.loadPlugin(p, slot: slot) }
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
                                Text(p.maker).font(Theme.tiny).foregroundStyle(Theme.label)
                            }
                        }
                        .listRowBackground(Color.white.opacity(0.04))
                    }
                    .scrollContentBackground(.hidden)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bg)
            .navigationTitle("Add effect to slot \((store.pickerSlot ?? 0) + 1)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { store.pickerSlot = nil }
                }
            }
        }
        .preferredColorScheme(.dark)
        .onAppear {
            plugins = store.availablePlugins
            loaded = true
        }
    }
}

/// A plugin's own screen, in a sheet.
struct PluginEditorSheet: View {
    let editor: GrooveStore.PluginEditor
    let close: () -> Void

    var body: some View {
        NavigationStack {
            AUViewHost(controller: editor.controller)
                .background(Color.black)
                .navigationTitle(editor.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done", action: close) }
                }
        }
        .preferredColorScheme(.dark)
        .presentationDetents([.medium, .large])
    }
}

struct AUViewHost: UIViewControllerRepresentable {
    let controller: UIViewController

    func makeUIViewController(context: Context) -> UIViewController {
        let host = UIViewController()
        host.view.backgroundColor = .black
        host.addChild(controller)
        controller.view.frame = host.view.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.view.addSubview(controller.view)
        controller.didMove(toParent: host)
        return host
    }

    func updateUIViewController(_ vc: UIViewController, context: Context) {}
}
