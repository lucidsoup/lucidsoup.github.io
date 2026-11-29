import XCTest
@testable import SoupGroove

final class SoundTests: XCTestCase {
    func testTuningIs432() {
        XCTAssertEqual(Tuning.freq(midi: 69), 432, accuracy: 1e-9)
        XCTAssertEqual(Tuning.freq(midi: 57), 216, accuracy: 1e-9)
        XCTAssertEqual(Tuning.freq(midi: 33), 54, accuracy: 1e-9)
        XCTAssertEqual(Tuning.rate(semitones: 12), 2, accuracy: 1e-9)
    }

    func testKitHasSixteenUsableSounds() {
        XCTAssertEqual(Kit.names.count, 16)
        for i in 0..<16 {
            let s = Kit.sound(i, sr: 48000)
            XCTAssertGreaterThan(s.count, 1000, Kit.names[i])
            let pk = SampleTools.peak(s)
            XCTAssertGreaterThan(pk, 0.3, Kit.names[i])
            XCTAssertLessThanOrEqual(pk, 1.0, Kit.names[i])
            XCTAssertFalse(s.contains { $0.isNaN }, Kit.names[i])
        }
    }

    func testResampleLength() {
        let x = [Float](repeating: 0.1, count: 44100)
        XCTAssertEqual(SampleTools.resample(x, from: 44100, to: 48000).count, 48000, accuracy: 1)
    }

    func testTrimAndNormalize() {
        var x = [Float](repeating: 0, count: 10000)
        for i in 4000..<5000 { x[i] = 0.2 }
        let y = SampleTools.trim(x)
        XCTAssertLessThan(y.count, 1100)
        XCTAssertEqual(SampleTools.peak(SampleTools.normalize(y)), 0.9, accuracy: 1e-5)
    }

    func testSilentRecordingGivesNothing() {
        XCTAssertTrue(SampleTools.prepareRecording([Float](repeating: 0, count: 48000), inRate: 48000, outRate: 48000).isEmpty)
    }

    func testRecordingIsCappedAtEightSeconds() {
        var x = [Float](repeating: 0, count: 48000 * 12)
        for i in stride(from: 0, to: x.count, by: 50) { x[i] = 0.5 }
        let y = SampleTools.prepareRecording(x, inRate: 48000, outRate: 48000)
        XCTAssertLessThanOrEqual(y.count, 48000 * 8)
    }

    func testSampleBlockRoundTrip() {
        let s: [Float] = [0.1, -0.2, 0.3]
        let b = SampleBlock.make(s)!
        XCTAssertEqual(SampleBlock.count(b), 3)
        XCTAssertEqual(SampleBlock.array(b), s)
        SampleBlock.free(b)
        XCTAssertNil(SampleBlock.make([]))
    }
}
