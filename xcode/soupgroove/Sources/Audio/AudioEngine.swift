import AVFoundation
import CoreAudioKit
import Synchronization
import UIKit

/// Settings of the built-in master effects. Codable so they are saved.
struct FXSettings: Codable, Equatable {
    var driveOn = false
    var drive: Float = 0.4          // 0...1
    var filter: Float = 0           // -1 low-pass ... 0 off ... +1 high-pass
    var delayOn = false
    var delayMix: Float = 0.3       // 0...1
    var delayFeedback: Float = 0.4  // 0...0.9
    var delayBeats: Double = 0.75   // dotted 8th
    var reverbOn = false
    var reverbMix: Float = 0.3      // 0...1
    var reverbRoom = 2              // index into AudioEngine.rooms
}

/// The AVAudioEngine graph:
///
///   pads (Core) → drive → filter → delay → reverb → AUv3 slot 1 → AUv3 slot 2 → out
///
/// The mic input is used only while a pad is being sampled.
final class AudioEngine {
    static let rooms: [(String, AVAudioUnitReverbPreset)] = [
        ("ROOM", .mediumRoom), ("PLATE", .plate), ("HALL", .largeHall), ("CATHEDRAL", .cathedral)
    ]
    static let pluginSlots = 2

    let core: Core
    let sampleRate: Double
    let enabled: Bool

    private let engine = AVAudioEngine()
    private var source: AVAudioSourceNode?
    private let format: AVAudioFormat

    private let drive = AVAudioUnitDistortion()
    private let filter = AVAudioUnitEQ(numberOfBands: 1)
    private let delay = AVAudioUnitDelay()
    private let reverb = AVAudioUnitReverb()
    private(set) var plugins: [AVAudioUnit?] = Array(repeating: nil, count: AudioEngine.pluginSlots)

    // Mic capture. The tap runs on its own thread.
    private let capLock = NSLock()
    private var captured: [Float] = []
    private var capturing = false
    private var captureRate: Double = 48000
    private var inputReady = false
    private let levelMilli = Atomic<Int>(0)

    // Old pad samples wait here until no voice can still be playing them.
    private var graveyard: [(UnsafeMutableRawPointer, TimeInterval)] = []

    var inputLevel: Float { Float(levelMilli.load(ordering: .relaxed)) / 1000 }

    init(enabled: Bool) {
        self.enabled = enabled
        if enabled { AudioEngine.configureSession() }
        let sr = enabled ? AVAudioSession.sharedInstance().sampleRate : 48000
        sampleRate = sr > 0 ? sr : 48000
        core = Core(sampleRate: sampleRate)
        format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 2)!
        guard enabled else { return }

        let core = self.core
        let node = AVAudioSourceNode(format: format) { _, _, frameCount, abl -> OSStatus in
            let list = UnsafeMutableAudioBufferListPointer(abl)
            guard list.count > 0, let l = list[0].mData?.assumingMemoryBound(to: Float.self) else { return noErr }
            let r = list.count > 1 ? list[1].mData?.assumingMemoryBound(to: Float.self) : nil
            core.render(frames: Int(frameCount), left: l, right: r)
            return noErr
        }
        source = node
        engine.attach(node)
        for n in [drive, filter, delay, reverb] as [AVAudioNode] { engine.attach(n) }
        setUpEffects()
        connectChain()
        start()

        NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            self?.connectChain()
            self?.start()
        }
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { [weak self] note in
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
            try? AVAudioSession.sharedInstance().setActive(true)
            self?.start()
        }
    }

    static func configureSession() {
        let s = AVAudioSession.sharedInstance()
        do {
            try s.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP])
            try s.setPreferredIOBufferDuration(0.005)
            try s.setActive(true)
        } catch {
            print("SoupGroove audio session: \(error)")
        }
    }

    func start() {
        guard enabled, !engine.isRunning else { return }
        engine.prepare()
        do { try engine.start() } catch { print("SoupGroove engine start: \(error)") }
    }

    // MARK: pads

    /// Main thread.
    func setPad(_ pad: Int, _ samples: [Float]) {
        let old = core.load(pad: pad, block: SampleBlock.make(samples))
        if let old { graveyard.append((old, ProcessInfo.processInfo.systemUptime)) }
    }

    func padSamples(_ pad: Int) -> [Float] {
        guard let b = core.slots[pad].block.load(ordering: .acquiring) else { return [] }
        return SampleBlock.array(b)
    }

    /// Frees replaced samples once they are older than the longest a voice can
    /// play (8 s at half speed, plus room).
    func reap() {
        let now = ProcessInfo.processInfo.systemUptime
        graveyard.removeAll { item in
            if now - item.1 > 25 { SampleBlock.free(item.0); return true }
            return false
        }
    }

    // MARK: mic

    func requestMic(_ done: @escaping (Bool) -> Void) {
        AVAudioApplication.requestRecordPermission { ok in
            DispatchQueue.main.async { done(ok) }
        }
    }

    var micGranted: Bool { AVAudioApplication.shared.recordPermission == .granted }
    var micDenied: Bool { AVAudioApplication.shared.recordPermission == .denied }

    /// Turns the input on the first time. Returns false if there is no mic.
    func prepareInput() -> Bool {
        guard enabled else { return false }
        if inputReady { return true }
        engine.stop()
        let fmt = engine.inputNode.outputFormat(forBus: 0)
        guard fmt.sampleRate > 0, fmt.channelCount > 0 else { start(); return false }
        captureRate = fmt.sampleRate
        inputReady = true
        start()
        return true
    }

    func beginCapture() {
        capLock.lock()
        captured.removeAll(keepingCapacity: true)
        capturing = true
        capLock.unlock()
        let input = engine.inputNode
        let fmt = input.outputFormat(forBus: 0)
        let maxFrames = Int(captureRate * 10)
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: fmt) { [weak self] buf, _ in
            guard let self, let ch = buf.floatChannelData?[0] else { return }
            let n = Int(buf.frameLength)
            var pk: Float = 0
            for i in 0..<n { pk = max(pk, abs(ch[i])) }
            self.levelMilli.store(Int(min(pk, 1) * 1000), ordering: .relaxed)
            self.capLock.lock()
            if self.capturing && self.captured.count < maxFrames {
                self.captured.append(contentsOf: UnsafeBufferPointer(start: ch, count: n))
            }
            self.capLock.unlock()
        }
    }

    /// Stops the mic and returns the sample, ready for a pad (empty if it was silence).
    func endCapture() -> [Float] {
        engine.inputNode.removeTap(onBus: 0)
        capLock.lock()
        capturing = false
        let raw = captured
        captured = []
        capLock.unlock()
        levelMilli.store(0, ordering: .relaxed)
        return SampleTools.prepareRecording(raw, inRate: captureRate, outRate: sampleRate)
    }

    // MARK: built-in effects

    private func setUpEffects() {
        drive.loadFactoryPreset(.multiDistortedCubed)
        let band = filter.bands[0]
        band.filterType = .lowPass
        band.frequency = 20000
        band.bandwidth = 0.5
        band.bypass = false
        delay.lowPassCutoff = 7000
        apply(FXSettings(), bpm: 120)
    }

    func apply(_ fx: FXSettings, bpm: Double) {
        drive.bypass = !fx.driveOn
        drive.preGain = -6 + fx.drive * 18
        drive.wetDryMix = 20 + fx.drive * 70

        let band = filter.bands[0]
        if abs(fx.filter) < 0.02 {
            filter.bypass = true
        } else if fx.filter < 0 {
            filter.bypass = false
            band.filterType = .resonantLowPass
            band.frequency = Float(20000 * pow(150.0 / 20000.0, Double(-fx.filter)))
        } else {
            filter.bypass = false
            band.filterType = .resonantHighPass
            band.frequency = Float(20 * pow(8000.0 / 20.0, Double(fx.filter)))
        }

        delay.bypass = !fx.delayOn
        delay.delayTime = min(2, 60 / max(bpm, 30) * fx.delayBeats)
        delay.feedback = fx.delayFeedback * 100
        delay.wetDryMix = fx.delayMix * 100

        reverb.bypass = !fx.reverbOn
        let room = AudioEngine.rooms[min(max(fx.reverbRoom, 0), AudioEngine.rooms.count - 1)].1
        reverb.loadFactoryPreset(room)
        reverb.wetDryMix = fx.reverbMix * 100
    }

    // MARK: AUv3 plugins

    struct PluginInfo: Identifiable {
        let id: String
        let name: String
        let maker: String
        let description: AudioComponentDescription
    }

    /// Every AUv3 (and system) effect on this device.
    static func availablePlugins() -> [PluginInfo] {
        let manager = AVAudioUnitComponentManager.shared()
        let types = [kAudioUnitType_Effect, kAudioUnitType_MusicEffect]
        let found = types.flatMap { type in
            manager.components(matching: AudioComponentDescription(
                componentType: type, componentSubType: 0, componentManufacturer: 0,
                componentFlags: 0, componentFlagsMask: 0))
        }
        return found.map { c in
            let d = c.audioComponentDescription
            return PluginInfo(
                id: "\(d.componentType)-\(d.componentSubType)-\(d.componentManufacturer)",
                name: c.name, maker: c.manufacturerName, description: d)
        }
        .sorted { ($0.maker, $0.name) < ($1.maker, $1.name) }
    }

    /// Loads an effect into a slot. Calls back on the main thread with an error text, or nil.
    func loadPlugin(_ desc: AudioComponentDescription, slot: Int, state: [String: Any]?,
                    done: @escaping (String?) -> Void) {
        guard enabled else { done("Audio is off."); return }
        AVAudioUnit.instantiate(with: desc, options: .loadOutOfProcess) { unit, error in
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                guard let unit else {
                    done(error?.localizedDescription ?? "The plugin did not load.")
                    return
                }
                if let state { unit.auAudioUnit.fullState = state }
                self.engine.stop()
                if let old = self.plugins[slot] { self.engine.detach(old) }
                self.engine.attach(unit)
                self.plugins[slot] = unit
                self.connectChain()
                self.start()
                done(nil)
            }
        }
    }

    func removePlugin(slot: Int) {
        guard let old = plugins[slot] else { return }
        engine.stop()
        engine.detach(old)
        plugins[slot] = nil
        connectChain()
        start()
    }

    func setPluginBypass(slot: Int, _ on: Bool) {
        plugins[slot]?.auAudioUnit.shouldBypassEffect = on
    }

    func pluginViewController(slot: Int, _ done: @escaping (UIViewController?) -> Void) {
        guard let unit = plugins[slot] else { done(nil); return }
        unit.auAudioUnit.requestViewController { vc in
            DispatchQueue.main.async { done(vc) }
        }
    }

    // MARK: graph

    private func connectChain() {
        guard let source else { return }
        let chain: [AVAudioNode] = [source, drive, filter, delay, reverb] + plugins.compactMap { $0 }
        for n in chain { engine.disconnectNodeOutput(n) }
        for (a, b) in zip(chain, chain.dropFirst()) {
            engine.connect(a, to: b, format: format)
        }
        engine.connect(chain.last!, to: engine.mainMixerNode, format: format)
    }
}
