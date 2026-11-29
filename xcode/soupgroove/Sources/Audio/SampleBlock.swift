import Foundation

/// One mono sample in a single raw block: an Int count, then that many Floats.
///
/// One pointer holds both the length and the data, so the render thread can
/// swap a pad's sample with a single atomic store and never see a new length
/// paired with an old buffer.
enum SampleBlock {
    static let header = 16

    static func make(_ s: [Float]) -> UnsafeMutableRawPointer? {
        guard !s.isEmpty else { return nil }
        let p = UnsafeMutableRawPointer.allocate(
            byteCount: header + s.count * MemoryLayout<Float>.stride, alignment: 16)
        p.storeBytes(of: s.count, as: Int.self)
        let f = (p + header).bindMemory(to: Float.self, capacity: s.count)
        s.withUnsafeBufferPointer { f.initialize(from: $0.baseAddress!, count: s.count) }
        return p
    }

    @inline(__always) static func count(_ p: UnsafeMutableRawPointer) -> Int {
        p.load(as: Int.self)
    }

    @inline(__always) static func samples(_ p: UnsafeMutableRawPointer) -> UnsafeMutablePointer<Float> {
        (p + header).assumingMemoryBound(to: Float.self)
    }

    static func array(_ p: UnsafeMutableRawPointer) -> [Float] {
        Array(UnsafeBufferPointer(start: samples(p), count: count(p)))
    }

    static func free(_ p: UnsafeMutableRawPointer) {
        p.deallocate()
    }
}
