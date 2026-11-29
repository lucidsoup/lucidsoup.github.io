import SwiftUI

/// The 16 steps of the selected pad, in two rows of eight.
struct StepGridView: View {
    @ObservedObject var store: GrooveStore

    var body: some View {
        let color = Theme.pad(store.selected)
        VStack(spacing: 6) {
            ForEach(0..<2, id: \.self) { row in
                HStack(spacing: 6) {
                    ForEach(0..<8, id: \.self) { col in
                        let s = row * 8 + col
                        StepCell(on: store.isOn(pad: store.selected, step: s),
                                 here: store.step == s,
                                 downbeat: s % 4 == 0,
                                 color: color)
                            .onTapGesture { store.toggleStep(s) }
                            .accessibilityLabel("Step \(s + 1)")
                    }
                }
            }
        }
    }
}

struct StepCell: View {
    let on: Bool
    let here: Bool
    let downbeat: Bool
    let color: Color

    var body: some View {
        RoundedRectangle(cornerRadius: 7)
            .fill(on ? color : Color.white.opacity(downbeat ? 0.10 : 0.05))
            .frame(height: 30)
            .overlay(RoundedRectangle(cornerRadius: 7)
                .strokeBorder(here ? Theme.acid : Color.white.opacity(0.06), lineWidth: here ? 2.5 : 1))
            .shadow(color: on ? color.opacity(0.6) : .clear, radius: 6)
            .brightness(here && on ? 0.25 : 0)
    }
}
