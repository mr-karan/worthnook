import Foundation

/// The extension cannot show the import table, so it copies the file here and
/// opens the app. The app reads the file into memory and deletes it at once,
/// with every other file still waiting: nothing stays on disk after the hand-over.
public struct StatementInbox: Sendable {
    let directory: URL

    init(directory: URL) {
        self.directory = directory
    }

    public func deposit(_ file: StatementFile) throws -> String {
        let token = UUID().uuidString
        let folder = directory.appending(path: token, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try file.data.write(to: folder.appending(path: Self.safeName(file.name)), options: [.atomic, .completeFileProtection])
        return token
    }

    public func take(_ token: String? = nil) -> StatementFile? {
        defer { try? FileManager.default.removeItem(at: directory) }
        let manager = FileManager.default
        let folders = (try? manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.creationDateKey])) ?? []
        let chosen = token.map { token in folders.filter { $0.lastPathComponent == token } }
            ?? folders.sorted { Self.created($0) > Self.created($1) }
        guard let folder = chosen.first,
              let file = try? manager.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).first,
              let data = try? Data(contentsOf: file) else { return nil }
        return StatementFile(name: file.lastPathComponent, data: data)
    }

    public var isEmpty: Bool {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path())) ?? []).isEmpty
    }

    private static func created(_ url: URL) -> Date {
        (try? url.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
    }

    /// The file's own name without any path, so a crafted name cannot leave the folder.
    static func safeName(_ name: String) -> String {
        let last = (name as NSString).lastPathComponent.replacingOccurrences(of: ":", with: "-")
        return last.isEmpty || last == "." || last == ".." ? "statement" : last
    }
}
