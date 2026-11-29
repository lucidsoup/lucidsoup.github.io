import SwiftUI

/// The LucidSoup palette: violet, magenta, acid green, and one focal cyan, on near-black.
enum Theme {
    static let bg = Color(red: 0.024, green: 0.024, blue: 0.043)
    static let panel = Color.white.opacity(0.035)
    static let edge = Color(red: 0.608, green: 0.482, blue: 1.0).opacity(0.22)
    static let violet = Color(red: 0.608, green: 0.482, blue: 1.0)
    static let magenta = Color(red: 0.831, green: 0.310, blue: 0.690)
    static let acid = Color(red: 0.541, green: 0.878, blue: 0.294)
    static let cyan = Color(red: 0.435, green: 0.890, blue: 0.910)
    static let label = Color(red: 0.706, green: 0.612, blue: 1.0)
    static let dim = Color.white.opacity(0.6)

    static let mono = Font.system(size: 11, weight: .bold, design: .monospaced)
    static let tiny = Font.system(size: 9, weight: .bold, design: .monospaced)

    private static let rowHues: [Double] = [257, 312, 102, 182]

    /// Each row of pads takes one of the four hues and drifts a little across.
    static func pad(_ p: Int) -> Color {
        let h = (rowHues[(p / 4) % 4] + Double(p % 4) * 9).truncatingRemainder(dividingBy: 360) / 360
        return Color(hue: h, saturation: 0.7, brightness: 0.98)
    }

    static var titleGradient: LinearGradient {
        LinearGradient(colors: [magenta, violet, acid, cyan], startPoint: .leading, endPoint: .trailing)
    }
}

/// A slow turning wash of the palette behind everything.
struct BrothBackground: View {
    var body: some View {
        ZStack {
            Theme.bg
            TimelineView(.animation(minimumInterval: 1.0 / 20)) { ctx in
                let t = ctx.date.timeIntervalSinceReferenceDate
                AngularGradient(
                    colors: [Theme.violet, Theme.magenta, Theme.acid, Theme.cyan, Theme.violet],
                    center: .center, angle: .degrees(t * 9))
                    .blur(radius: 90)
                    .opacity(0.2)
                    .scaleEffect(1.4)
            }
        }
        .ignoresSafeArea()
    }
}

/// A small pill button used all over the app.
struct Chip: View {
    let text: String
    var on = false
    var color: Color = Theme.violet
    var body: some View {
        Text(text)
            .font(Theme.mono)
            .tracking(1.2)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .foregroundStyle(on ? Color.black : Color.white.opacity(0.85))
            .background(Capsule().fill(on ? color : Color.white.opacity(0.06)))
            .overlay(Capsule().strokeBorder(on ? color : Theme.edge, lineWidth: 1))
            .shadow(color: on ? color.opacity(0.6) : .clear, radius: 8)
    }
}

/// Small-caps label above a control.
struct Caption: View {
    let text: String
    var body: some View {
        Text(text).font(Theme.tiny).tracking(1.6).foregroundStyle(Theme.label)
    }
}
