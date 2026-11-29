import Foundation
import Synchronization

/// Where a live hit lands while recording: this step if it came in the first
/// half of the step, else the next one.
enum Quantize {
    static func target(step: Int, phase: Double, steps: Int) -> Int {
        phase < 0.5 ? step : (step + 1) % steps
    }
}

/// One pad's sample pointer, swapped atomically.
final class PadSlot {
    let block = Atomic<UnsafeMutableRawPointer?>(nil)
}

/// The real-time part: sequencer clock and sample voices, rendered sample by
/// sample on the audio thread. No locks, no allocation in `render`.
///
/// Threads:
/// - `trigger`, `load`, the control atomics and the per-pad arrays are
///   written from the main thread.
/// - `render` runs on the audio thread. It also writes `pattern` (live
///   recording) and `hits`. Single bytes and words, so those races are benign.
final class Core {
    static let pads = 16
    static let steps = 16
    static let voiceCount = 24
    static let ringSize = 256

    let sampleRate: Double
    let slots: [PadSlot]

    /// pads × steps, 1 = hit.
    let pattern: UnsafeMutablePointer<UInt8>
    /// A live hit recorded ahead of the playhead sets this, so the sequencer
    /// does not play the same hit a second time when it gets there.
    let skip: UnsafeMutablePointer<UInt8>
    let gain: UnsafeMutablePointer<Float>
    let rate: UnsafeMutablePointer<Float>
    /// Incremented every time a pad sounds. The UI watches these to flash pads.
    let hits: UnsafeMutablePointer<UInt32>

    let playing = Atomic<Bool>(false)
    let recording = Atomic<Bool>(false)
    let bpmX100 = Atomic<Int>(12000)
    let swingPct = Atomic<Int>(0)
    let masterMilli = Atomic<Int>(800)
    let currentStep = Atomic<Int>(-1)

    // Live hits from the UI: a single-producer, single-consumer ring.
    private let ring: UnsafeMutablePointer<Int32>
    private let head = Atomic<Int>(0)
    private let tail = Atomic<Int>(0)

    // Voices.
    private let vBlock: UnsafeMutablePointer<UnsafeMutableRawPointer?>
    private let vPad: UnsafeMutablePointer<Int>
    private let vAge: UnsafeMutablePointer<Int>
    private let vPos: UnsafeMutablePointer<Double>
    private let vRate: UnsafeMutablePointer<Double>
    private let vGain: UnsafeMutablePointer<Float>

    // Audio-thread-only clock state.
    private var step = -1
    private var stepPos = 0.0
    private var stepLen = 1.0
    private var wasPlaying = false
    private var age = 0

    init(sampleRate: Double) {
        self.sampleRate = sampleRate
        slots = (0..<Core.pads).map { _ in PadSlot() }
        let cells = Core.pads * Core.steps
        pattern = .allocate(capacity: cells); pattern.initialize(repeating: 0, count: cells)
        skip = .allocate(capacity: cells); skip.initialize(repeating: 0, count: cells)
        gain = .allocate(capacity: Core.pads); gain.initialize(repeating: 0.9, count: Core.pads)
        rate = .allocate(capacity: Core.pads); rate.initialize(repeating: 1, count: Core.pads)
        hits = .allocate(capacity: Core.pads); hits.initialize(repeating: 0, count: Core.pads)
        ring = .allocate(capacity: Core.ringSize); ring.initialize(repeating: 0, count: Core.ringSize)
        let v = Core.voiceCount
        vBlock = .allocate(capacity: v); vBlock.initialize(repeating: nil, count: v)
        vPad = .allocate(capacity: v); vPad.initialize(repeating: -1, count: v)
        vAge = .allocate(capacity: v); vAge.initialize(repeating: 0, count: v)
        vPos = .allocate(capacity: v); vPos.initialize(repeating: 0, count: v)
        vRate = .allocate(capacity: v); vRate.initialize(repeating: 1, count: v)
        vGain = .allocate(capacity: v); vGain.initialize(repeating: 0, count: v)
    }

    deinit {
        for s in slots {
            if let b = s.block.exchange(nil, ordering: .acquiringAndReleasing) { SampleBlock.free(b) }
        }
        pattern.deallocate(); skip.deallocate(); gain.deallocate(); rate.deallocate()
        hits.deallocate(); ring.deallocate()
        vBlock.deallocate(); vPad.deallocate(); vAge.deallocate()
        vPos.deallocate(); vRate.deallocate(); vGain.deallocate()
    }

    // MARK: main thread

    /// Plays a pad as soon as the next audio buffer starts.
    func trigger(_ pad: Int) {
        let h = head.load(ordering: .relaxed)
        let next = (h + 1) % Core.ringSize
        if next == tail.load(ordering: .acquiring) { return }   // full: drop
        ring[h] = Int32(pad)
        head.store(next, ordering: .releasing)
    }

    /// Puts a new sample on a pad. Returns the old block: free it only when
    /// it cannot still be playing.
    @discardableResult
    func load(pad: Int, block: UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer? {
        slots[pad].block.exchange(block, ordering: .acquiringAndReleasing)
    }

    // MARK: audio thread

    func render(frames: Int, left: UnsafeMutablePointer<Float>, right: UnsafeMutablePointer<Float>?) {
        let isPlaying = playing.load(ordering: .relaxed)
        if isPlaying != wasPlaying {
            if isPlaying {
                step = -1
                stepPos = 0
                skip.update(repeating: 0, count: Core.pads * Core.steps)
            } else {
                currentStep.store(-1, ordering: .relaxed)
            }
            wasPlaying = isPlaying
        }

        // Live hits.
        let rec = recording.load(ordering: .relaxed)
        var t = tail.load(ordering: .relaxed)
        let h = head.load(ordering: .acquiring)
        while t != h {
            let pad = Int(ring[t])
            t = (t + 1) % Core.ringSize
            guard pad >= 0 && pad < Core.pads else { continue }
            startVoice(pad)
            if rec && isPlaying && step >= 0 {
                let q = Quantize.target(step: step, phase: stepPos / stepLen, steps: Core.steps)
                pattern[pad * Core.steps + q] = 1
                if q != step { skip[pad * Core.steps + q] = 1 }
            }
        }
        tail.store(t, ordering: .releasing)

        let bpm = max(30, Double(bpmX100.load(ordering: .relaxed)) / 100)
        let base = sampleRate * 60 / bpm / 4                       // one 16th note
        let sw = Double(min(max(swingPct.load(ordering: .relaxed), 0), 40)) / 100
        let master = Float(masterMilli.load(ordering: .relaxed)) / 1000

        for f in 0..<frames {
            if isPlaying {
                if step < 0 || stepPos >= stepLen {
                    stepPos = step < 0 ? 0 : stepPos - stepLen
                    step = (step + 1) % Core.steps
                    stepLen = base * (step % 2 == 0 ? 1 + sw : 1 - sw)
                    currentStep.store(step, ordering: .relaxed)
                    for p in 0..<Core.pads {
                        let i = p * Core.steps + step
                        if skip[i] != 0 { skip[i] = 0 } else if pattern[i] != 0 { startVoice(p) }
                    }
                }
                stepPos += 1
            }

            var mix: Float = 0
            for v in 0..<Core.voiceCount {
                guard let b = vBlock[v] else { continue }
                let n = SampleBlock.count(b)
                let pos = vPos[v]
                let i = Int(pos)
                if i + 1 >= n { vBlock[v] = nil; continue }
                let d = SampleBlock.samples(b)
                let fr = Float(pos - Double(i))
                mix += (d[i] + (d[i + 1] - d[i]) * fr) * vGain[v]
                vPos[v] = pos + vRate[v]
            }
            let out = tanhf(mix * master)
            left[f] = out
            right?[f] = out
        }
    }

    /// One voice per pad: a pad that is already sounding restarts.
    private func startVoice(_ pad: Int) {
        guard let b = slots[pad].block.load(ordering: .acquiring) else { return }
        var pick = -1
        for v in 0..<Core.voiceCount where vBlock[v] != nil && vPad[v] == pad { pick = v; break }
        if pick < 0 {
            for v in 0..<Core.voiceCount where vBlock[v] == nil { pick = v; break }
        }
        if pick < 0 {
            var oldest = Int.max
            pick = 0
            for v in 0..<Core.voiceCount where vAge[v] < oldest { oldest = vAge[v]; pick = v }
        }
        age &+= 1
        vBlock[pick] = b
        vPad[pick] = pad
        vAge[pick] = age
        vPos[pick] = 0
        vRate[pick] = Double(min(max(rate[pad], 0.25), 4))
        vGain[pick] = gain[pad]
        hits[pad] &+= 1
    }
}
