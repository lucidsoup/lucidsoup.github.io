import SwiftUI

/// The FX page: the master effects every pad goes through.
struct FXView: View {
    @ObservedObject var store: GrooveStore

    private let delayTimes: [(String, Double)] = [("1/16", 0.25), ("1/8", 0.5), ("1/8.", 0.75), ("1/4", 1), ("1/4.", 1.5)]

    var body: some View {
        let fx = store.fx
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 12) {
                // FILTER: one knob, the way a DJ mixer does it.
                HStack(spacing: 10) {
                    Caption(text: "FILTER").frame(width: 54, alignment: .leading)
                    Text("LP").font(Theme.tiny).foregroundStyle(Theme.dim)
                    Slider(value: bind(\.filter), in: -1...1)
                    Text("HP").font(Theme.tiny).foregroundStyle(Theme.dim)
                    Button { store.updateFX { $0.filter = 0 } } label: {
                        Chip(text: "OFF", on: abs(fx.filter) < 0.02, color: Theme.cyan)
                    }
                }

                HStack(spacing: 10) {
                    toggle("DRIVE", on: fx.driveOn) { $0.driveOn.toggle() }
                    Slider(value: bind(\.drive), in: 0...1)
                }

                HStack(spacing: 10) {
                    toggle("DELAY", on: fx.delayOn) { $0.delayOn.toggle() }
                    Menu {
                        ForEach(delayTimes.indices, id: \.self) { i in
                            let beats = delayTimes[i].1
                            Button(delayTimes[i].0) { store.updateFX { $0.delayBeats = beats } }
                        }
                    } label: {
                        Chip(text: delayTimes.first(where: { $0.1 == fx.delayBeats })?.0 ?? "TIME")
                    }
                    VStack(spacing: 2) {
                        Slider(value: bind(\.delayMix), in: 0...1)
                        Slider(value: bind(\.delayFeedback), in: 0...0.9)
                    }
                }
                HStack { Spacer(); Text("MIX · FEEDBACK").font(Theme.tiny).foregroundStyle(Theme.dim) }
                    .padding(.top, -10)

                HStack(spacing: 10) {
                    toggle("REVERB", on: fx.reverbOn) { $0.reverbOn.toggle() }
                    Menu {
                        ForEach(AudioEngine.rooms.indices, id: \.self) { i in
                            Button(AudioEngine.rooms[i].0) { store.updateFX { $0.reverbRoom = i } }
                        }
                    } label: {
                        Chip(text: AudioEngine.rooms[min(max(fx.reverbRoom, 0), AudioEngine.rooms.count - 1)].0)
                    }
                    Slider(value: bind(\.reverbMix), in: 0...1)
                }
            }
            .buttonStyle(.plain)
            .tint(Theme.cyan)
        }
    }

    private func bind(_ key: WritableKeyPath<FXSettings, Float>) -> Binding<Float> {
        Binding(get: { store.fx[keyPath: key] },
                set: { v in store.updateFX { $0[keyPath: key] = v } })
    }

    private func toggle(_ name: String, on: Bool, _ change: @escaping (inout FXSettings) -> Void) -> some View {
        Button { store.updateFX(change) } label: {
            Chip(text: name, on: on, color: Theme.cyan).frame(width: 84, alignment: .leading)
        }
    }
}
