import Foundation
import SwiftUI
import Synchronization
import UIKit

/// UI state, and the bridge between the views and the audio engine.
/// Used from the main thread only.
final class GrooveStore: ObservableObject {
    enum Mode { case play, sample }
    enum Page { case pad, fx, plugins }

    struct PluginSlotView {
        var name: String
        var maker: String
        var bypass: Bool
    }

    let audio: AudioEngine
    let names = Kit.names

    @Published var mode: Mode = .play
    @Published var page: Page = .pad
    @Published var selected = 0
    @Published private(set) var playing = false
    @Published private(set) var recordArmed = false
    @Published private(set) var bpm: Double = 120
    @Published private(set) var swing: Double = 0
    @Published private(set) var pattern = [UInt8](repeating: 0, count: Core.pads * Core.steps)
    @Published private(set) var gains = [Float](repeating: 0.9, count: Core.pads)
    @Published private(set) var pitches = [Float](repeating: 0, count: Core.pads)
    @Published private(set) var custom = [Bool](repeating: false, count: Core.pads)
    @Published private(set) var step = -1
    @Published private(set) var lit: Set<Int> = []
    @Published private(set) var capturingPad: Int?
    @Published private(set) var level: Float = 0
    @Published private(set) var fx = FXSettings()
    @Published private(set) var slots: [PluginSlotView?] = Array(repeating: nil, count: AudioEngine.pluginSlots)
    @Published var message: String?

    // Plugin picker and editor.
    @Published var pickerSlot: Int?
    @Published var editor: PluginEditor?
    struct PluginEditor: Identifiable {
        let id = UUID()
        let title: String
        let controller: UIViewController
    }

    private var lastHits = [UInt32](repeating: 0, count: Core.pads)
    private var litUntil = [TimeInterval](repeating: 0, count: Core.pads)
    private var timer: Timer?
    private var saveWork: DispatchWorkItem?
    private var messageWork: DispatchWorkItem?
    private var ticks = 0

    init(audioEnabled: Bool) {
        audio = AudioEngine(enabled: audioEnabled)
        let core = audio.core

        if let st = Storage.loadState(), st.pattern.count == pattern.count,
           st.gains.count == Core.pads, st.pitches.count == Core.pads, st.custom.count == Core.pads {
            bpm = st.bpm; swing = st.swing; pattern = st.pattern
            gains = st.gains; pitches = st.pitches; custom = st.custom; fx = st.fx
        } else {
            pattern = GrooveStore.demoPattern()
        }

        for p in 0..<Core.pads {
            if custom[p], let saved = Storage.loadPad(p), !saved.samples.isEmpty {
                audio.setPad(p, SampleTools.resample(saved.samples, from: saved.rate, to: audio.sampleRate))
            } else {
                custom[p] = false
                audio.setPad(p, Kit.sound(p, sr: audio.sampleRate))
            }
            core.gain[p] = gains[p]
            core.rate[p] = Float(Tuning.rate(semitones: Double(pitches[p])))
        }
        for i in 0..<pattern.count { core.pattern[i] = pattern[i] }
        core.bpmX100.store(Int(bpm * 100), ordering: .relaxed)
        core.swingPct.store(Int(swing), ordering: .relaxed)
        audio.apply(fx, bpm: bpm)

        if audioEnabled {
            restorePlugins()
            let t = Timer(timeInterval: 1.0 / 30, repeats: true) { [weak self] _ in self?.tick() }
            RunLoop.main.add(t, forMode: .common)
            timer = t
        }
    }

    static func demoPattern() -> [UInt8] {
        var p = [UInt8](repeating: 0, count: Core.pads * Core.steps)
        func on(_ pad: Int, _ steps: [Int]) { for s in steps { p[pad * Core.steps + s] = 1 } }
        on(0, [0, 7, 8, 10])          // kick
        on(1, [4, 12])                // snare
        on(3, [0, 2, 4, 6, 8, 10, 12, 14]) // hat
        on(4, [14])                   // open hat
        on(12, [0, 3])                // bass A
        on(14, [8, 11])               // bass E
        return p
    }

    // MARK: polling

    private func tick() {
        let core = audio.core
        let s = core.currentStep.load(ordering: .relaxed)
        if s != step { step = s }

        let now = ProcessInfo.processInfo.systemUptime
        var newLit = Set<Int>()
        for p in 0..<Core.pads {
            let h = core.hits[p]
            if h != lastHits[p] { lastHits[p] = h; litUntil[p] = now + 0.11 }
            if litUntil[p] > now { newLit.insert(p) }
        }
        if newLit != lit { lit = newLit }

        // Live recording writes into the pattern on the audio thread.
        if recordArmed && playing {
            let snap = Array(UnsafeBufferPointer(start: core.pattern, count: pattern.count))
            if snap != pattern { pattern = snap; scheduleSave() }
        }
        if capturingPad != nil { level = audio.inputLevel }

        ticks += 1
        if ticks % 60 == 0 { audio.reap() }
    }

    // MARK: transport

    func togglePlay() {
        playing.toggle()
        audio.core.playing.store(playing, ordering: .relaxed)
        let on = playing
        DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = on }   // no sleep while playing
    }

    func toggleRecord() {
        recordArmed.toggle()
        audio.core.recording.store(recordArmed, ordering: .relaxed)
        if recordArmed && !playing { togglePlay() }
    }

    func setBPM(_ v: Double) {
        bpm = min(max(v.rounded(), 40), 220)
        audio.core.bpmX100.store(Int(bpm * 100), ordering: .relaxed)
        audio.apply(fx, bpm: bpm)        // the delay follows the tempo
        scheduleSave()
    }

    func setSwing(_ v: Double) {
        swing = v
        audio.core.swingPct.store(Int(v), ordering: .relaxed)
        scheduleSave()
    }

    // MARK: pads

    func padDown(_ p: Int) {
        selected = p
        switch mode {
        case .play: audio.core.trigger(p)
        case .sample: startCapture(p)
        }
    }

    func padUp(_ p: Int) {
        if mode == .sample, capturingPad == p { stopCapture() }
    }

    func setGain(_ v: Float) {
        gains[selected] = v
        audio.core.gain[selected] = v
        scheduleSave()
    }

    func setPitch(_ v: Float) {
        pitches[selected] = v.rounded()
        audio.core.rate[selected] = Float(Tuning.rate(semitones: Double(pitches[selected])))
        scheduleSave()
    }

    func resetSound() {
        let p = selected
        audio.setPad(p, Kit.sound(p, sr: audio.sampleRate))
        custom[p] = false
        Storage.deletePad(p)
        scheduleSave()
        audio.core.trigger(p)
        say("\(names[p]) is back to the kit sound.")
    }

    // MARK: steps

    func isOn(pad: Int, step: Int) -> Bool { pattern[pad * Core.steps + step] != 0 }

    func toggleStep(_ s: Int) {
        let i = selected * Core.steps + s
        let v: UInt8 = pattern[i] == 0 ? 1 : 0
        pattern[i] = v
        audio.core.pattern[i] = v
        scheduleSave()
    }

    func clearPadSteps() {
        for s in 0..<Core.steps {
            let i = selected * Core.steps + s
            pattern[i] = 0
            audio.core.pattern[i] = 0
        }
        scheduleSave()
    }

    func clearAll() {
        for i in 0..<pattern.count { pattern[i] = 0; audio.core.pattern[i] = 0 }
        scheduleSave()
        say("Pattern cleared.")
    }

    // MARK: sampling

    private func startCapture(_ p: Int) {
        guard capturingPad == nil else { return }
        if audio.micDenied {
            say("Microphone is off for SoupGroove. Turn it on in Settings › SoupGroove.")
            return
        }
        guard audio.micGranted else {
            audio.requestMic { [weak self] ok in
                self?.say(ok ? "Microphone ready. Hold a pad to record." : "No microphone access.")
            }
            return
        }
        guard audio.prepareInput() else { say("No microphone found."); return }
        audio.beginCapture()
        capturingPad = p
        level = 0
    }

    private func stopCapture() {
        guard let p = capturingPad else { return }
        let samples = audio.endCapture()
        capturingPad = nil
        level = 0
        guard !samples.isEmpty else { say("Too quiet. Nothing recorded."); return }
        audio.setPad(p, samples)
        custom[p] = true
        Storage.savePad(p, samples, rate: audio.sampleRate)
        scheduleSave()
        audio.core.trigger(p)
        say(String(format: "%.1f s recorded to %@.", Double(samples.count) / audio.sampleRate, names[p]))
    }

    // MARK: effects

    func updateFX(_ change: (inout FXSettings) -> Void) {
        var f = fx
        change(&f)
        guard f != fx else { return }
        fx = f
        audio.apply(f, bpm: bpm)
        scheduleSave()
    }

    // MARK: plugins

    var availablePlugins: [AudioEngine.PluginInfo] { AudioEngine.availablePlugins() }

    func loadPlugin(_ info: AudioEngine.PluginInfo, slot: Int) {
        pickerSlot = nil
        say("Loading \(info.name)…")
        audio.loadPlugin(info.description, slot: slot, state: nil) { [weak self] err in
            guard let self else { return }
            if let err { self.say(err); return }
            self.slots[slot] = PluginSlotView(name: info.name, maker: info.maker, bypass: false)
            self.savePlugins()
            self.say("\(info.name) is on slot \(slot + 1).")
        }
    }

    func removePlugin(slot: Int) {
        audio.removePlugin(slot: slot)
        slots[slot] = nil
        savePlugins()
    }

    func toggleBypass(slot: Int) {
        guard var s = slots[slot] else { return }
        s.bypass.toggle()
        slots[slot] = s
        audio.setPluginBypass(slot: slot, s.bypass)
        savePlugins()
    }

    func openPlugin(slot: Int) {
        guard let s = slots[slot] else { return }
        audio.pluginViewController(slot: slot) { [weak self] vc in
            guard let self else { return }
            guard let vc else { self.say("\(s.name) has no screen of its own."); return }
            self.editor = PluginEditor(title: s.name, controller: vc)
        }
    }

    /// Saves the plugin states too, so call it after editing a plugin.
    func savePlugins() {
        var list: [SavedPlugin?] = []
        for slot in 0..<AudioEngine.pluginSlots {
            guard let unit = audio.plugins[slot], let view = slots[slot] else { list.append(nil); continue }
            let d = unit.audioComponentDescription
            list.append(SavedPlugin(
                type: d.componentType, subType: d.componentSubType, manufacturer: d.componentManufacturer,
                name: view.name, bypass: view.bypass,
                state: SavedPlugin.encodeState(unit.auAudioUnit.fullState)))
        }
        Storage.savePlugins(list)
    }

    private func restorePlugins() {
        let saved = Storage.loadPlugins()
        for (slot, item) in saved.prefix(AudioEngine.pluginSlots).enumerated() {
            guard let item else { continue }
            audio.loadPlugin(item.description, slot: slot, state: item.fullState) { [weak self] err in
                guard let self else { return }
                if let err { self.say("\(item.name) did not load: \(err)"); return }
                self.slots[slot] = PluginSlotView(name: item.name, maker: "", bypass: item.bypass)
                self.audio.setPluginBypass(slot: slot, item.bypass)
            }
        }
    }

    // MARK: saving and messages

    private func scheduleSave() {
        saveWork?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self else { return }
            Storage.saveState(GrooveState(bpm: self.bpm, swing: self.swing, pattern: self.pattern,
                                          gains: self.gains, pitches: self.pitches,
                                          custom: self.custom, fx: self.fx))
        }
        saveWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: w)
    }

    func say(_ text: String) {
        message = text
        messageWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.message = nil }
        messageWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.6, execute: w)
    }
}
