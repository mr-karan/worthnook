import Foundation
import CryptoKit

public actor ResponseCache {
    public struct Entry: Sendable { public let body: Data; public let fetchedAt: Date }
    private struct Metadata: Codable {
        let path: String
        let method: String
        let fetchedAt: Date
        var lastUsed: Date
    }
    private let directory: URL
    private let capacity: Int
    private var indexURL: URL { directory.appendingPathComponent("index.json") }

    public init(directory: URL, capacity: Int = 300) {
        self.directory = directory; self.capacity = capacity
    }

    static func key(method: String, path: String, query: [URLQueryItem] = []) -> String {
        let sorted = query.sorted { ($0.name, $0.value ?? "") < ($1.name, $1.value ?? "") }
        var components = URLComponents(); components.queryItems = sorted.isEmpty ? nil : sorted
        return "\(method.uppercased()) \(path)\(components.percentEncodedQuery.map { "?\($0)" } ?? "")"
    }

    static func protect(_ url: URL) {
        #if os(iOS)
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        #endif
    }

    private func location(for key: String) -> URL {
        let name = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent(name).appendingPathExtension("json")
    }

    private func index() throws -> [String: Metadata] {
        guard FileManager.default.fileExists(atPath: indexURL.path) else { return [:] }
        return try JSONDecoder().decode([String: Metadata].self, from: Data(contentsOf: indexURL))
    }

    private func persist(_ index: [String: Metadata]) throws {
        try JSONEncoder().encode(index).write(to: indexURL, options: .atomic)
        Self.protect(indexURL)
    }

    public func load(method: String = "GET", path: String, query: [URLQueryItem] = []) throws -> Entry? {
        let key = Self.key(method: method, path: path, query: query)
        var entries = try index()
        guard var metadata = entries[key] else { return nil }
        let url = location(for: key)
        guard FileManager.default.fileExists(atPath: url.path) else {
            entries.removeValue(forKey: key)
            try persist(entries)
            return nil
        }
        let body = try Data(contentsOf: url)
        metadata.lastUsed = Date()
        entries[key] = metadata
        try persist(entries)
        return Entry(body: body, fetchedAt: metadata.fetchedAt)
    }

    public func store(_ body: Data, method: String = "GET", path: String, query: [URLQueryItem] = []) throws {
        let key = Self.key(method: method, path: path, query: query)
        let url = location(for: key)
        try body.write(to: url, options: .atomic)
        Self.protect(url)
        var entries = try index()
        let now = Date()
        entries[key] = Metadata(path: path, method: method.uppercased(), fetchedAt: now, lastUsed: now)
        if entries.count > capacity {
            for victim in entries.sorted(by: { $0.value.lastUsed < $1.value.lastUsed }).prefix(entries.count - capacity) {
                try FileManager.default.removeItem(at: location(for: victim.key))
                entries.removeValue(forKey: victim.key)
            }
        }
        try persist(entries)
    }

    func invalidate(pathPrefix: String) throws {
        var entries = try index()
        for (key, metadata) in entries where metadata.path == pathPrefix || metadata.path.hasPrefix(pathPrefix + "/") {
            let url = location(for: key)
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
            entries.removeValue(forKey: key)
        }
        try persist(entries)
    }
}
