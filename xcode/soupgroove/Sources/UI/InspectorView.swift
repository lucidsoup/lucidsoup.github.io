import SwiftUI

/// The PAD page: the selected pad's level, pitch and sound.
struct InspectorView: View {
    @ObservedObject var store: GrooveStore

    var body: some View {
        let p = store.selected
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Circle().fill(Theme.pad(p)).frame(width: 10, height: 10)
                    .shadow(color: Theme.pad(p), radius: 5)
                Text(store.names[p]).font(.system(size: 15, weight: .black, design: .monospaced))
                Text(store.custom[p] ? "SAMPLED" : "KIT")
                    .font(Theme.tiny)
                    .foregroundStyle(store.custom[p] ? Theme.acid : Theme.dim)
                Spacer()
                Button { store.clearPadSteps() } label: { Chip(text: "CLEAR STEPS") }
                Button { store.resetSound() } label: { Chip(text: "KIT SOUND") }
                    .disabled(!store.custom[p])
                    .opacity(store.custom[p] ? 1 : 0.4)
            }
            .buttonStyle(.plain)

            row("VOL", value: String(format: "%.0f%%", store.gains[p] * 100)) {
                Slider(value: Binding(get: { store.gains[p] }, set: { store.setGain($0) }), in: 0...1.5)
            }
            row("PITCH", value: String(format: "%+.0f st", store.pitches[p])) {
                Slider(value: Binding(get: { store.pitches[p] }, set: { store.setPitch($0) }), in: -12...12, step: 1)
            }

            Text(store.mode == .sample
                 ? "SAMPLE: hold a pad and make a sound. Let go to stop. It goes on that pad."
                 : (store.recordArmed
                    ? "REC: play pads while the pattern runs. Each hit goes into the nearest step."
                    : "Tap a step to switch it. Tap REC to play hits into the pattern."))
                .font(.system(size: 11))
                .foregroundStyle(Theme.dim)
                .lineLimit(2)
        }
        .tint(Theme.pad(p))
    }

    private func row<C: View>(_ label: String, value: String, @ViewBuilder control: () -> C) -> some View {
        HStack(spacing: 10) {
            Caption(text: label).frame(width: 42, alignment: .leading)
            control()
            Text(value).font(Theme.mono).foregroundStyle(Theme.dim).frame(width: 54, alignment: .trailing)
        }
    }
}
