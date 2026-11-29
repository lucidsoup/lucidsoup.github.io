import XCTest
import Synchronization
@testable import SoupGroove

/// The sequencer and the live recording, rendered offline at 48 kHz.
final class CoreTests: XCTestCase {
    let sr = 48000.0

    private func makeCore() -> Core {
        let c = Core(sampleRate: sr)
        c.load(pad: 0, block: SampleBlock.make([Float](repeating: 0.5, count: 200)))
        c.gain[0] = 1
        c.rate[0] = 1
        c.bpmX100.store(12000, ordering: .relaxed)     // 120 BPM: a 16th is 0.125 s
        return c
    }

    /// Renders `seconds` of audio; returns the peak output.
    @discardableResult
    private func render(_ c: Core, seconds: Double) -> Float {
        var left = [Float](repeating: 0, count: 256)
        var right = [Float](repeating: 0, count: 256)
        var done = 0
        let total = Int(seconds * sr)
        var peak: Float = 0
        while done < total {
            let n = min(256, total - done)
            left.withUnsafeMutableBufferPointer { l in
                right.withUnsafeMutableBufferPointer { r in
                    c.render(frames: n, left: l.baseAddress!, right: r.baseAddress!)
                }
            }
            for i in 0..<n { peak = max(peak, abs(left[i])) }
            done += n
        }
        return peak
    }

    func testPatternPlaysOnItsSteps() {
        let c = makeCore()
        c.pattern[0] = 1        // step 1
        c.pattern[8] = 1        // step 9
        c.playing.store(true, ordering: .relaxed)
        render(c, seconds: 2.0) // exactly one bar of 16 steps
        XCTAssertEqual(c.hits[0], 2)
    }

    func testNothingPlaysWhenStopped() {
        let c = makeCore()
        c.pattern[0] = 1
        let peak = render(c, seconds: 1)
        XCTAssertEqual(c.hits[0], 0)
        XCTAssertEqual(peak, 0)
    }

    func testLiveHitMakesSound() {
        let c = makeCore()
        c.trigger(0)
        let peak = render(c, seconds: 0.01)
        XCTAssertEqual(c.hits[0], 1)
        XCTAssertGreaterThan(peak, 0.1)
    }

    func testRecordedHitEarlyInStepLandsOnThatStep() {
        let c = makeCore()
        c.recording.store(true, ordering: .relaxed)
        c.playing.store(true, ordering: .relaxed)
        render(c, seconds: 0.13)            // 5 ms into step 2
        c.trigger(0)
        render(c, seconds: 0.01)
        XCTAssertEqual(c.pattern[1], 1)
        XCTAssertEqual(c.pattern[2], 0)
    }

    func testRecordedHitLateInStepMovesToNextStepAndDoesNotDouble() {
        let c = makeCore()
        c.recording.store(true, ordering: .relaxed)
        c.playing.store(true, ordering: .relaxed)
        render(c, seconds: 0.2)             // 60% into step 2
        c.trigger(0)
        render(c, seconds: 0.01)
        XCTAssertEqual(c.pattern[2], 1)
        render(c, seconds: 0.1)             // through step 3
        XCTAssertEqual(c.hits[0], 1, "the live hit must not play again on step 3")
        render(c, seconds: 2.0)             // next bar plays it
        XCTAssertEqual(c.hits[0], 2)
    }

    func testNotRecordingLeavesPatternAlone() {
        let c = makeCore()
        c.playing.store(true, ordering: .relaxed)
        render(c, seconds: 0.2)
        c.trigger(0)
        render(c, seconds: 0.01)
        XCTAssertFalse((0..<16).contains { c.pattern[$0] != 0 })
    }

    func testQuantize() {
        XCTAssertEqual(Quantize.target(step: 3, phase: 0.1, steps: 16), 3)
        XCTAssertEqual(Quantize.target(step: 3, phase: 0.7, steps: 16), 4)
        XCTAssertEqual(Quantize.target(step: 15, phase: 0.9, steps: 16), 0)
    }

    func testSwingKeepsTheBarLength() {
        let c = makeCore()
        c.swingPct.store(30, ordering: .relaxed)
        c.pattern[0] = 1
        c.playing.store(true, ordering: .relaxed)
        render(c, seconds: 1.99)
        XCTAssertEqual(c.hits[0], 1)
        render(c, seconds: 0.02)
        XCTAssertEqual(c.hits[0], 2)
    }
}
