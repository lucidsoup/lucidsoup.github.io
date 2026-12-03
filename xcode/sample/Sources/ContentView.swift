import SwiftUI

struct ContentView: View {
    var body: some View {
        TimelineView(.animation) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            ZStack {
                Color(red: 0.024, green: 0.024, blue: 0.043).ignoresSafeArea()

                AngularGradient(
                    colors: (0..<Broth.hues.count + 1).map { i in
                        Color(hue: Broth.hue(index: i, at: t), saturation: 0.75, brightness: 0.9)
                    },
                    center: .center,
                    angle: .degrees(t * 12)
                )
                .blur(radius: 60)
                .opacity(0.55)
                .ignoresSafeArea()

                VStack(spacing: 14) {
                    Text("SOUPSAMPLE")
                        .font(.system(size: 34, weight: .black, design: .rounded))
                        .tracking(4)
                    Text("built on a GitHub Mac")
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(.white.opacity(0.7))
                }
                .foregroundStyle(.white)
                .padding(28)
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 22))
            }
        }
    }
}
