import Foundation
import AudioToolbox

/// Everything except the samples and plugin states. Small, so it is JSON.
struct GrooveState: Codable {
    var bpm: Double
    var swing: Double
    var pattern: [UInt8]
    var gains: [Float]
    var pitches: [Float]
    var custom: [Bool]
    var fx: FXSettings
}

/// A loaded AUv3, as saved.
struct SavedPlugin: Codable {
    var type: UInt32
    var subType: UInt32
    var manufacturer: UInt32
    var name: String
    var bypass: Bool
    var state: Data?           // the plugin's fullState, as a binary plist

    var description: AudioComponentDescription {
        AudioComponentDescription(componentType: type, componentSubType: subType,
                                  componentManufacturer: manufacturer, componentFlags: 0, componentFlagsMask: 0)
    }

    var fullState: [String: Any]? {
        guard let state else { return nil }
        return (try? PropertyListSerialization.propertyList(from: state, format: nil)) as? [String: Any]
    }

    static func encodeState(_ s: [String: Any]?) -> Data? {
        guard let s else { return nil }
        return try? PropertyListSerialization.data(fromPropertyList: s, format: .binary, options: 0)
    }
}

/// Files in Documents/SoupGroove. Recorded pads are raw Float32 with an
/// 8-byte sample-rate header.
enum Storage {
    static var dir: URL {
        let d = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("SoupGroove", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    private static var stateURL: URL { dir.appendingPathComponent("state.json") }
    private static var pluginsURL: URL { dir.appendingPathComponent("plugins.json") }
    private static func padURL(_ p: Int) -> URL { dir.appendingPathComponent(String(format: "pad-%02d.f32", p)) }

    static func loadState() -> GrooveState? {
        guard let d = try? Data(contentsOf: stateURL) else { return nil }
        return try? JSONDecoder().decode(GrooveState.self, from: d)
    }

    static func saveState(_ s: GrooveState) {
        if let d = try? JSONEncoder().encode(s) { try? d.write(to: stateURL, options: .atomic) }
    }

    static func loadPlugins() -> [SavedPlugin?] {
        guard let d = try? Data(contentsOf: pluginsURL),
              let list = try? JSONDecoder().decode([SavedPlugin?].self, from: d) else { return [] }
        return list
    }

    static func savePlugins(_ list: [SavedPlugin?]) {
        if let d = try? JSONEncoder().encode(list) { try? d.write(to: pluginsURL, options: .atomic) }
    }

    static func savePad(_ p: Int, _ samples: [Float], rate: Double) {
        var d = Data()
        withUnsafeBytes(of: rate) { d.append(contentsOf: $0) }
        samples.withUnsafeBufferPointer { d.append($0) }
        try? d.write(to: padURL(p), options: .atomic)
    }

    static func loadPad(_ p: Int) -> (samples: [Float], rate: Double)? {
        guard let d = try? Data(contentsOf: padURL(p)), d.count > 8 else { return nil }
        let rate = d.prefix(8).withUnsafeBytes { $0.loadUnaligned(as: Double.self) }
        let body = d.dropFirst(8)
        var samples = [Float](repeating: 0, count: body.count / MemoryLayout<Float>.stride)
        _ = samples.withUnsafeMutableBytes { body.copyBytes(to: $0) }
        return (samples, rate)
    }

    static func deletePad(_ p: Int) {
        try? FileManager.default.removeItem(at: padURL(p))
    }
}
