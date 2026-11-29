import SwiftUI

struct PadGridView: View {
    @ObservedObject var store: GrooveStore
    private let gap: CGFloat = 9

    var body: some View {
        GeometryReader { geo in
            let side = max(40, min((geo.size.width - gap * 3) / 4, (geo.size.height - gap * 3) / 4))
            VStack(spacing: gap) {
                ForEach(0..<4, id: \.self) { row in
                    HStack(spacing: gap) {
                        ForEach(0..<4, id: \.self) { col in
                            PadView(store: store, pad: row * 4 + col)
                                .frame(width: side, height: side)
                        }
                    }
                }
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
    }
}

struct PadView: View {
    @ObservedObject var store: GrooveStore
    let pad: Int
    @State private var pressed = false

    var body: some View {
        let color = Theme.pad(pad)
        let lit = pressed || store.lit.contains(pad)
        let capturing = store.capturingPad == pad
        let selected = store.selected == pad

        ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: 14)
                .fill(LinearGradient(
                    colors: [color.opacity(lit ? 0.95 : 0.30), color.opacity(lit ? 0.5 : 0.07)],
                    startPoint: .topLeading, endPoint: .bottomTrailing))
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(capturing ? Theme.magenta : (selected ? Color.white.opacity(0.9) : color.opacity(0.45)),
                              lineWidth: capturing ? 3 : (selected ? 2 : 1))

            VStack(alignment: .leading, spacing: 3) {
                if store.mode == .sample {
                    Image(systemName: capturing ? "mic.fill" : "mic")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(capturing ? Theme.magenta : .white.opacity(0.75))
                }
                Spacer(minLength: 0)
                Text(store.names[pad])
                    .font(Theme.mono)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                if store.custom[pad] {
                    Text("SAMPLED").font(Theme.tiny).foregroundStyle(Theme.acid)
                }
            }
            .padding(8)
            .foregroundStyle(.white.opacity(lit ? 1 : 0.82))
        }
        .overlay(alignment: .bottom) {
            if capturing {
                Capsule()
                    .fill(Theme.magenta)
                    .frame(height: 5)
                    .scaleEffect(x: CGFloat(max(0.04, store.level)), anchor: .leading)
                    .padding(.horizontal, 8).padding(.bottom, 6)
            }
        }
        .shadow(color: color.opacity(lit ? 0.85 : 0), radius: lit ? 16 : 0)
        .scaleEffect(pressed ? 0.95 : 1)
        .animation(.easeOut(duration: 0.1), value: lit)
        .contentShape(Rectangle())
        // Touch-down, not tap: a pad must sound the moment the finger lands.
        .gesture(DragGesture(minimumDistance: 0)
            .onChanged { _ in
                if !pressed { pressed = true; store.padDown(pad) }
            }
            .onEnded { _ in
                pressed = false
                store.padUp(pad)
            })
        .accessibilityLabel(store.names[pad])
        .accessibilityAddTraits(.isButton)
    }
}
