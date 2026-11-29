import SwiftUI

struct TransportView: View {
    @ObservedObject var store: GrooveStore
    @State private var dragFrom: Double?
    @State private var confirmClear = false

    var body: some View {
        HStack(spacing: 10) {
            Button { store.togglePlay() } label: {
                Image(systemName: store.playing ? "stop.fill" : "play.fill")
                    .font(.system(size: 18, weight: .black))
                    .frame(width: 46, height: 46)
                    .foregroundStyle(store.playing ? Color.black : Color.white)
                    .background(Circle().fill(store.playing ? Theme.acid : Color.white.opacity(0.08)))
                    .overlay(Circle().strokeBorder(Theme.acid.opacity(0.7), lineWidth: 1.5))
                    .shadow(color: store.playing ? Theme.acid.opacity(0.7) : .clear, radius: 10)
            }
            .accessibilityLabel(store.playing ? "Stop" : "Play")

            Button { store.toggleRecord() } label: {
                HStack(spacing: 6) {
                    Circle().fill(store.recordArmed ? Color.red : Color.red.opacity(0.45)).frame(width: 10, height: 10)
                    Text("REC").font(Theme.mono)
                }
                .padding(.horizontal, 12).frame(height: 46)
                .foregroundStyle(.white)
                .background(Capsule().fill(store.recordArmed ? Theme.magenta.opacity(0.55) : Color.white.opacity(0.06)))
                .overlay(Capsule().strokeBorder(Theme.magenta.opacity(store.recordArmed ? 1 : 0.4), lineWidth: 1.5))
                .shadow(color: store.recordArmed ? Theme.magenta.opacity(0.8) : .clear, radius: 10)
            }
            .accessibilityLabel("Record pads into the pattern")

            // BPM: tap − / +, or drag the number up and down.
            HStack(spacing: 2) {
                Button { store.setBPM(store.bpm - 1) } label: { Image(systemName: "minus").frame(width: 26, height: 46) }
                VStack(spacing: 0) {
                    Text("\(Int(store.bpm))").font(.system(size: 20, weight: .black, design: .monospaced))
                    Caption(text: "BPM")
                }
                .frame(width: 52)
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 2)
                    .onChanged { v in
                        if dragFrom == nil { dragFrom = store.bpm }
                        store.setBPM((dragFrom ?? store.bpm) - Double(v.translation.height) / 4)
                    }
                    .onEnded { _ in dragFrom = nil })
                Button { store.setBPM(store.bpm + 1) } label: { Image(systemName: "plus").frame(width: 26, height: 46) }
            }
            .foregroundStyle(.white)
            .background(Capsule().fill(Color.white.opacity(0.05)))

            Menu {
                ForEach([0, 10, 20, 30, 40], id: \.self) { v in
                    Button("Swing \(v)%") { store.setSwing(Double(v)) }
                }
            } label: {
                VStack(spacing: 0) {
                    Text("\(Int(store.swing))%").font(.system(size: 15, weight: .black, design: .monospaced))
                    Caption(text: "SWING")
                }
                .frame(width: 54, height: 46)
                .foregroundStyle(.white)
                .background(Capsule().fill(Color.white.opacity(0.05)))
            }

            Spacer(minLength: 0)

            Button { confirmClear = true } label: {
                Image(systemName: "trash").font(.system(size: 15, weight: .bold)).frame(width: 36, height: 46)
                    .foregroundStyle(Theme.dim)
            }
            .confirmationDialog("Clear the whole pattern?", isPresented: $confirmClear, titleVisibility: .visible) {
                Button("Clear pattern", role: .destructive) { store.clearAll() }
            }
        }
        .buttonStyle(.plain)
    }
}
