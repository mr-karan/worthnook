import Foundation
import Testing
@testable import WorthnookKit

private func capture(replying outcome: StubServer.Outcome) async throws -> (TestGroup, Session, Result<CaptureSubmissionResult, Error>) {
    let server = StubServer()
    server.route { _ in outcome }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let submission = CaptureSubmission(spool: test.group.spool)
    let result = await Result { try await submission.submit(sender: "HDFCBK", body: "Rs 450 paid to merchant", receivedAt: 1_790_000_000_123, using: test.client(session)) }
    return (test, session, result)
}

@Test func networkFailureSpoolsOriginalEvidenceForRetry() async throws {
    let (test, session, result) = try await capture(replying: .offline)
    guard case .success(.spooled) = result else { Issue.record("Network failure must preserve the message as evidence"); return }
    let pending = try await test.group.spool.pending(for: session.identity)
    #expect(pending.count == 1)
    #expect(pending.first?.sender == "HDFCBK")
    #expect(pending.first?.body == "Rs 450 paid to merchant")
    #expect(pending.first?.receivedAt == 1_790_000_000_123)
    #expect(pending.first?.capturedBy == "user-1")
    #expect(pending.first?.server == session.server)
}

@Test(arguments: [429, 502, 503, 504, 400, 401, 404, 422])
func captureSubmissionDistinguishesTemporaryFromPermanentHTTP(_ status: Int) async throws {
    let (test, session, result) = try await capture(replying: StubServer.json(#"{"error":"Unavailable"}"#, status: status))
    if status == 429 || status >= 500 {
        guard case .success(.spooled) = result else { Issue.record("Transient failure must spool"); return }
        #expect(try await test.group.spool.pending(for: session.identity).count == 1)
    } else {
        guard case .failure(let error) = result, error is APIError else { Issue.record("Permanent failure must propagate"); return }
        #expect(try await test.group.spool.pending(for: session.identity).isEmpty)
    }
}

@Test func cancelledDrainPreservesEvidenceWithoutRecordingFailure() async throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let spool = try EvidenceSpool(directory: directory)
    let identity = SessionIdentity(server: ServerOrigin("https://money.example.org")!, userID: "user")
    try await spool.enqueue(sender: "BANK", body: "Rs 123 paid", receivedAt: 1, for: identity)
    await #expect(throws: CancellationError.self) {
        try await spool.drain(for: identity) { _ in throw CancellationError() }
    }
    let pending = try await spool.pending(for: identity)
    #expect(pending.count == 1)
    #expect(pending.first?.attemptCount == 0)
    #expect(pending.first?.lastError == nil)
}
