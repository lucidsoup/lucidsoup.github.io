import Foundation

/// The built-in kit, synthesized at launch. Every pitched part is tuned from
/// A4 = 432 Hz (A1 = 54 Hz, A3 = 216 Hz).
enum Kit {
    static let names = [
        "KICK", "SNARE", "CLAP", "HAT",
        "OPEN HAT", "RIM", "TOM LO", "TOM MID",
        "TOM HI", "COWBELL", "SHAKER", "ZAP",
        "BASS A", "BASS C", "BASS E", "STAB"
    ]

    static func sound(_ i: Int, sr: Double) -> [Float] {
        let two = 2 * Double.pi
        var noise = Noise(seed: UInt32(1000 + i))
        switch i {
        case 0: // kick: a sine falling to A1
            var ph = 0.0
            return make(0.55, sr, level: 0.95) { t in
                let f = 54 + 130 * exp(-t * 26)
                ph += two * f / sr
                let click = t < 0.002 ? Double(noise.next()) * 0.25 : 0
                return sin(ph) * exp(-t * 6.5) + click
            }
        case 1: // snare: A3 body + noise
            var hp = HighPass()
            return make(0.32, sr, level: 0.85) { t in
                let tone = sin(two * 216 * t) * exp(-t * 30) * 0.55 + sin(two * 324 * t) * exp(-t * 38) * 0.3
                return tone + hp.run(noise.next()) * exp(-t * 15) * 0.75
            }
        case 2: // clap: three bursts and a tail
            var hp = HighPass()
            return make(0.4, sr, level: 0.8) { t in
                var env = 0.0
                for k in 0..<3 {
                    let s = Double(k) * 0.011
                    if t >= s { env += exp(-(t - s) * 170) }
                }
                if t >= 0.033 { env += exp(-(t - 0.033) * 13) * 0.6 }
                return hp.run(noise.next()) * env
            }
        case 3: // closed hat
            var hp = HighPass()
            return make(0.09, sr, level: 0.55) { t in hp.run(noise.next()) * exp(-t * 55) }
        case 4: // open hat
            var hp = HighPass()
            return make(0.6, sr, level: 0.5) { t in hp.run(noise.next()) * exp(-t * 7) }
        case 5: // rim: A6 ping + click
            var hp = HighPass()
            return make(0.07, sr, level: 0.6) { t in
                sin(two * 1728 * t) * exp(-t * 90) + hp.run(noise.next()) * exp(-t * 220) * 0.4
            }
        case 6, 7, 8: // toms on D3, F3, A3
            let f0 = Tuning.freq(midi: [50, 53, 57][i - 6])
            var ph = 0.0
            return make(0.45, sr, level: 0.85) { t in
                ph += two * f0 * (1 + 0.35 * exp(-t * 20)) / sr
                return sin(ph) * exp(-t * 9)
            }
        case 9: // cowbell: two square partials
            var lp = 0.0
            return make(0.35, sr, level: 0.5) { t in
                let a = sin(two * 540 * t) >= 0 ? 1.0 : -1.0
                let b = sin(two * 810 * t) >= 0 ? 1.0 : -1.0
                lp += ((a + b) * 0.5 - lp) * 0.35
                return lp * exp(-t * 12)
            }
        case 10: // shaker
            var hp = HighPass()
            return make(0.18, sr, level: 0.45) { t in
                let env = min(1, t / 0.02) * exp(-max(0, t - 0.02) * 30)
                return hp.run(noise.next()) * env
            }
        case 11: // zap: down to A2
            var ph = 0.0
            return make(0.3, sr, level: 0.6) { t in
                ph += two * (108 + 1620 * exp(-t * 25)) / sr
                return sin(ph) * exp(-t * 8)
            }
        case 12, 13, 14: // bass on A1, C2, E2
            let f = Tuning.freq(midi: [33, 36, 40][i - 12])
            return make(0.7, sr, level: 0.85) { t in
                var s = 0.0
                for k in 1...8 {
                    s += sin(two * Double(k) * f * t) / Double(k) * exp(-t * (2 + Double(k) * 1.6))
                }
                return s * min(1, t / 0.003)
            }
        default: // stab: A minor (A3 C4 E4)
            let notes = [57.0, 60, 64].map { Tuning.freq(midi: $0) }
            return make(0.6, sr, level: 0.6) { t in
                var s = 0.0
                for f in notes {
                    for k in 1...6 { s += sin(two * Double(k) * f * t) / Double(k) }
                }
                return s * exp(-t * 6) * min(1, t / 0.004)
            }
        }
    }

    private static func make(_ seconds: Double, _ sr: Double, level: Float, _ f: (Double) -> Double) -> [Float] {
        let n = Int(seconds * sr)
        var y = [Float](repeating: 0, count: n)
        for i in 0..<n { y[i] = Float(f(Double(i) / sr)) }
        y = SampleTools.normalize(y, to: level)
        return SampleTools.fade(y, inSamples: 0, outSamples: Int(0.005 * sr))
    }

    /// Repeatable white noise.
    struct Noise {
        var s: UInt32
        init(seed: UInt32) { s = seed }
        mutating func next() -> Float {
            s = s &* 1664525 &+ 1013904223
            return Float(Int32(bitPattern: s)) / Float(Int32.max)
        }
    }

    /// One-zero high-pass: enough to make noise hissy.
    struct HighPass {
        var prev: Float = 0
        mutating func run(_ x: Float) -> Double {
            defer { prev = x }
            return Double(x - prev) * 0.5
        }
    }
}
