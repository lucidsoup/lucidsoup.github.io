import Foundation

/// A4 = 432 Hz. Every pitched sound in the app comes from here.
enum Tuning {
    static let a4: Double = 432

    static func freq(midi: Double) -> Double {
        a4 * pow(2, (midi - 69) / 12)
    }

    /// Playback rate for a pitch shift in semitones.
    static func rate(semitones: Double) -> Double {
        pow(2, semitones / 12)
    }
}

/// Plain functions on mono Float arrays. No audio framework, so tests reach them.
enum SampleTools {
    static func resample(_ x: [Float], from: Double, to: Double) -> [Float] {
        guard !x.isEmpty, from > 0, to > 0, abs(from - to) > 0.5 else { return x }
        let ratio = from / to
        let n = Int(Double(x.count) / ratio)
        guard n > 1 else { return [] }
        var y = [Float](repeating: 0, count: n)
        let last = x.count - 1
        for i in 0..<n {
            let p = Double(i) * ratio
            let j = min(Int(p), last)
            let fr = Float(p - Double(j))
            let a = x[j], b = x[min(j + 1, last)]
            y[i] = a + (b - a) * fr
        }
        return y
    }

    static func peak(_ x: [Float]) -> Float {
        x.reduce(0) { max($0, abs($1)) }
    }

    /// Cuts silence off both ends. "Silence" is relative to the loudest part,
    /// because a phone mic's level changes a lot from room to room.
    static func trim(_ x: [Float], relative: Float = 0.06, floor: Float = 0.004, preroll: Int = 48) -> [Float] {
        let threshold = max(peak(x) * relative, floor)
        guard let first = x.firstIndex(where: { abs($0) >= threshold }),
              let last = x.lastIndex(where: { abs($0) >= threshold }) else { return [] }
        return Array(x[max(0, first - preroll)...last])
    }

    static func normalize(_ x: [Float], to target: Float = 0.9) -> [Float] {
        let m = peak(x)
        guard m > 0 else { return x }
        let g = target / m
        return x.map { $0 * g }
    }

    static func fade(_ x: [Float], inSamples: Int, outSamples: Int) -> [Float] {
        var y = x
        let n = y.count
        let fi = min(inSamples, n), fo = min(outSamples, n)
        if fi > 0 { for i in 0..<fi { y[i] *= Float(i) / Float(fi) } }
        if fo > 0 { for i in 0..<fo { y[n - 1 - i] *= Float(i) / Float(fo) } }
        return y
    }

    /// Mic capture → pad sample: resample, trim, cap the length, normalize, de-click.
    static func prepareRecording(_ raw: [Float], inRate: Double, outRate: Double, maxSeconds: Double = 8) -> [Float] {
        var y = resample(raw, from: inRate, to: outRate)
        y = trim(y)
        let cap = Int(maxSeconds * outRate)
        if y.count > cap { y = Array(y.prefix(cap)) }
        guard y.count > Int(0.02 * outRate) else { return [] }
        y = normalize(y)
        return fade(y, inSamples: Int(0.001 * outRate), outSamples: Int(0.008 * outRate))
    }
}
