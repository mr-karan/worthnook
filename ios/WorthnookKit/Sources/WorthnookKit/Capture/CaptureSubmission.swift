import Foundation

public enum CaptureSubmissionResult: Sendable {
    case accepted(IngestCapture)
    case spooled
}

public struct CaptureSubmission: Sendable {
    public let spool: EvidenceSpool
    public init(spool: EvidenceSpool) { self.spool = spool }

    /// Sends a bank message as `client`'s user. When the server cannot take it
    /// now, the message waits on this phone for that same server and user.
    /// A signed-out or unreadable session spools nothing.
    public func submit(sender: String, body: String, receivedAt: Int, using client: APIClient) async throws -> CaptureSubmissionResult {
        guard let identity = client.identity else { throw APIError.signedOut }
        do {
            return .accepted(try await client.ingestSMS(sender: sender, body: body, receivedAt: receivedAt, capturedBy: identity.userID))
        } catch {
            guard let apiError = error as? APIError, apiError.shouldRetryEvidence else { throw error }
            try await spool.enqueue(sender: sender, body: body, receivedAt: receivedAt, for: identity)
            return .spooled
        }
    }
}
