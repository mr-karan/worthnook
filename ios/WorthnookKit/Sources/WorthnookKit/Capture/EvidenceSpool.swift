import Foundation

/// Bank messages that wait on this phone until their server accepts them. Each
/// message names the server and user it was captured for and goes nowhere else.
public actor EvidenceSpool {
    public struct Message: Codable, Sendable, Identifiable {
        public let id: UUID
        public let sender: String
        public let body: String
        public let receivedAt: Int
        public let capturedBy: String
        /// Nil only in messages spooled before sign-in replaced API keys. Their
        /// destination cannot be proven, so they are held and never sent.
        public let server: ServerOrigin?
        public let createdAt: Date
        public var attemptCount: Int
        public var lastError: String?
        public var flagged: Bool { attemptCount >= 10 || createdAt <= Date().addingTimeInterval(-30 * 24 * 3600) }
        public var destination: SessionIdentity? { server.map { SessionIdentity(server: $0, userID: capturedBy) } }
    }
    private let directory: URL
    public init(directory: URL) throws {
        self.directory = directory
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        Self.protect(directory)
    }
    private static func protect(_ url: URL) {
        #if os(iOS)
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        #endif
    }
    private func url(_ id: UUID) -> URL { directory.appendingPathComponent(id.uuidString).appendingPathExtension("json") }
    private func persist(_ message: Message) throws {
        let path = url(message.id)
        try JSONEncoder().encode(message).write(to: path, options: .atomic)
        Self.protect(path)
    }
    @discardableResult
    public func enqueue(sender: String, body: String, receivedAt: Int, for identity: SessionIdentity) throws -> Message {
        let message = Message(id: UUID(), sender: sender, body: body, receivedAt: receivedAt, capturedBy: identity.userID,
                              server: identity.server, createdAt: Date(), attemptCount: 0, lastError: nil)
        try persist(message)
        return message
    }

    private func stored() throws -> (messages: [Message], unreadable: Int) {
        var messages: [Message] = []
        var unreadable = 0
        for file in try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        where file.pathExtension == "json" {
            if let message = try? JSONDecoder().decode(Message.self, from: Data(contentsOf: file)) { messages.append(message) }
            else { unreadable += 1 }
        }
        messages.sort { ($0.receivedAt, $0.createdAt, $0.id.uuidString) < ($1.receivedAt, $1.createdAt, $1.id.uuidString) }
        return (messages, unreadable)
    }

    public func pending(for identity: SessionIdentity) throws -> [Message] {
        try stored().messages.filter { $0.destination == identity }
    }

    public func heldCount(excluding identity: SessionIdentity) throws -> Int {
        let (messages, unreadable) = try stored()
        return messages.filter { $0.destination != identity }.count + unreadable
    }

    /// Sends the messages for `identity`, oldest first. A failure counts an
    /// attempt and moves on; a temporary one stops the drain. A signed-out or
    /// unreadable session stops it without counting an attempt and rethrows.
    public func drain(for identity: SessionIdentity, send: @Sendable (Message) async throws -> Void) async throws {
        for var message in try pending(for: identity) {
            do {
                try await send(message)
                try FileManager.default.removeItem(at: url(message.id))
            } catch is CancellationError {
                throw CancellationError()
            } catch APIError.signedOut {
                throw APIError.signedOut
            } catch APIError.storageUnavailable {
                throw APIError.storageUnavailable
            } catch {
                message.attemptCount += 1
                message.lastError = String(describing: error)
                try persist(message)
                if let apiError = error as? APIError, apiError.shouldRetryEvidence { break }
            }
        }
    }
}
