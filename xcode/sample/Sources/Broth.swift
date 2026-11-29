import Foundation

/// The colour logic, kept apart from the view so the tests can reach it.
enum Broth {
    /// The site's accent hues, in turns (0...1): violet, magenta, acid green, focal cyan.
    static let hues: [Double] = [257.0 / 360.0, 312.0 / 360.0, 102.0 / 360.0, 182.0 / 360.0]

    /// One full turn of the colour wheel takes this many seconds.
    static let period: Double = 24

    /// The hue of stop `index` at time `t` seconds. Always in 0..<1.
    static func hue(index: Int, at t: Double) -> Double {
        let base = hues[((index % hues.count) + hues.count) % hues.count]
        let shifted = base + t / period
        return shifted - shifted.rounded(.down)
    }
}
