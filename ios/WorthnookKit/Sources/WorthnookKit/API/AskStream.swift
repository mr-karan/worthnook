import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct AskMessage: Codable, Sendable, Hashable {
    public enum Role: String, Codable, Sendable { case user, assistant }
    public let role: Role
    public let content: String
    public init(role: Role, content: String) { self.role = role; self.content = content }
}

/// One server-sent event from `POST /api/v1/ai/ask`; a stream ends with exactly one `done` or `error`.
public enum AskEvent: Sendable, Equatable {
    /// A read the model made, labelled with its resolved arguments, such as `budget_plan(2026-12)`.
    case tool(name: String, label: String)
    case delta(String)
    case done(tools: [String])
    case error(String)
}

extension AskEvent: Decodable {
    private enum CodingKeys: String, CodingKey { case type, name, label, text, tools, message }
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(String.self, forKey: .type) {
        case "tool": self = .tool(name: try container.decode(String.self, forKey: .name), label: try container.decode(String.self, forKey: .label))
        case "delta": self = .delta(try container.decode(String.self, forKey: .text))
        case "done": self = .done(tools: try container.decode([String].self, forKey: .tools))
        case "error": self = .error(try container.decode(String.self, forKey: .message))
        case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: container, debugDescription: "Unknown Ask event \(other)")
        }
    }

    /// The server writes each event as one `data:` line of JSON; comments, blank lines and other fields carry nothing.
    public static func parse(line: String) throws -> AskEvent? {
        guard line.hasPrefix("data:") else { return nil }
        let payload = line.dropFirst(5).drop(while: { $0 == " " })
        guard !payload.isEmpty else { return nil }
        do { return try JSONDecoder().decode(AskEvent.self, from: Data(payload.utf8)) }
        catch { throw APIError.incompatibleResponse }
    }
}

/// Streams one Ask answer over `URLSession.bytes(for:)`; read-only, so nothing is cached or invalidated.
public struct AskStreamClient: Sendable {
    let client: APIClient
    public init(client: APIClient) { self.client = client }

    public func ask(_ messages: [AskMessage]) -> AsyncThrowingStream<AskEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    try await stream(messages) { continuation.yield($0) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func stream(_ messages: [AskMessage], yield: (AskEvent) -> Void) async throws {
        var request = try await client.authorizedRequest("POST", "ai/ask", body: AskBody(messages: messages))
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 120
        let bytes: URLSession.AsyncBytes
        let response: URLResponse
        do { (bytes, response) = try await client.transport.bytes(for: request) }
        catch {
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { throw CancellationError() }
            throw APIError.unreachable
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.unreachable }
        if http.statusCode == 401 { throw await client.endSession() }
        guard (200..<300).contains(http.statusCode) else {
            var body = Data()
            for try await byte in bytes { body.append(byte) }
            throw APIError.map(status: http.statusCode, data: body, retryAfter: http.value(forHTTPHeaderField: "Retry-After"))
        }
        for try await line in bytes.lines {
            guard let event = try AskEvent.parse(line: line) else { continue }
            yield(event)
            switch event {
            case .done, .error: return
            case .tool, .delta: continue
            }
        }
    }
}

struct AskBody: Codable, Sendable { let messages: [AskMessage] }
