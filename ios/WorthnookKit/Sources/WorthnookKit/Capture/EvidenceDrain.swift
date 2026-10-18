import Foundation

public enum EvidenceDrain {
    public static func drain(_ spool: EvidenceSpool, using client: APIClient) async throws {
        guard let identity = client.identity else { return }
        try await spool.drain(for: identity) { message in
            try Task.checkCancellation()
            _ = try await client.ingestSMS(sender: message.sender, body: message.body,
                                          receivedAt: message.receivedAt, capturedBy: message.capturedBy)
        }
    }
}
