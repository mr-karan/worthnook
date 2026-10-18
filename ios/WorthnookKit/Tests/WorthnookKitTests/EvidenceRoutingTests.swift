import Foundation
import Testing
@testable import WorthnookKit

private let accepted = #"{"capture":null,"ignored":true}"#

@Test func legacyAndUnreadableMessagesAreHeldNotSentNotDeleted() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(accepted) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let spoolDirectory = test.directory.appending(path: "evidence-spool")
    let legacy = Data(#"{"id":"\#(UUID().uuidString)","sender":"BANK","body":"Rs 10 paid","receivedAt":1,"capturedBy":"user-1","createdAt":0,"attemptCount":0}"#.utf8)
    try legacy.write(to: spoolDirectory.appending(path: "\(UUID().uuidString).json"))
    try Data("{".utf8).write(to: spoolDirectory.appending(path: "\(UUID().uuidString).json"))
    try await test.group.spool.enqueue(sender: "BANK", body: "Rs 20 paid", receivedAt: 2, for: session.identity)

    #expect(try await test.group.spool.heldCount(excluding: session.identity) == 2)
    server.forgetRequests()
    try await EvidenceDrain.drain(test.group.spool, using: test.client(session))
    let sent = server.requests.map { request in
        request.body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["body"] as? String
    }
    #expect(sent == ["Rs 20 paid"])
    #expect(try await test.group.spool.pending(for: session.identity).isEmpty)
    #expect(try await test.group.spool.heldCount(excluding: session.identity) == 2)
    #expect(try FileManager.default.contentsOfDirectory(atPath: spoolDirectory.path).count == 2)
}

@Test func messageDrainsOnlyToTheServerAndUserItWasCapturedFor() async throws {
    let home = StubServer(port: 8443)
    let other = StubServer()
    for server in [home, other] { server.route { _ in StubServer.json(accepted) } }
    let test = try TestGroup()
    let homeSession = try await test.signIn(home)
    try await test.group.spool.enqueue(sender: "BANK", body: "Rs 30 paid", receivedAt: 3, for: homeSession.identity)
    let samePersonOtherPort = SessionIdentity(server: ServerOrigin("https://\(home.origin.host)")!, userID: "user-1")
    #expect(try await test.group.spool.pending(for: samePersonOtherPort).isEmpty)

    let otherSession = try await test.signIn(other)
    home.forgetRequests()
    try await EvidenceDrain.drain(test.group.spool, using: test.client(otherSession))
    #expect(other.requests.filter { $0.url.path == "/api/v1/sms/ingest" }.isEmpty)
    #expect(try await test.group.spool.heldCount(excluding: otherSession.identity) == 1)

    let again = try await test.signIn(home)
    try await EvidenceDrain.drain(test.group.spool, using: test.client(again))
    let ingest = try #require(home.requests.last { $0.url.path == "/api/v1/sms/ingest" })
    let sent = try #require(ingest.body)
    let body = try #require(JSONSerialization.jsonObject(with: sent) as? [String: Any])
    #expect(body["capturedBy"] as? String == "user-1")
    #expect(body["body"] as? String == "Rs 30 paid")
    #expect(try await test.group.spool.pending(for: again.identity).isEmpty)
}

@Test func signedOutDrainStopsWithoutCountingAnAttempt() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(#"{"error":"Not logged in.","code":"unauthorized"}"#, status: 401) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    try await test.group.spool.enqueue(sender: "BANK", body: "first", receivedAt: 1, for: session.identity)
    try await test.group.spool.enqueue(sender: "BANK", body: "second", receivedAt: 2, for: session.identity)
    server.forgetRequests()
    await #expect(throws: APIError.signedOut) { try await EvidenceDrain.drain(test.group.spool, using: test.client(session)) }
    #expect(server.requests.count == 1)
    let waiting = try await test.group.spool.pending(for: session.identity)
    #expect(waiting.map(\.body) == ["first", "second"])
    #expect(waiting.map(\.attemptCount) == [0, 0])
}

@Test func captureSpoolsForItsSessionOnlyWhenTheServerIsUnreachable() async throws {
    let server = StubServer()
    let mode = Collected<String>()
    server.route { _ in mode.values.last == "revoked"
        ? StubServer.json(#"{"error":"Not logged in.","code":"unauthorized"}"#, status: 401)
        : .offline }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let submission = CaptureSubmission(spool: test.group.spool)
    guard case .spooled = try await submission.submit(sender: "HDFCBK", body: "Rs 450 paid", receivedAt: 7, using: test.client(session)) else {
        Issue.record("An unreachable server must keep the message on the phone")
        return
    }
    let waiting = try await test.group.spool.pending(for: session.identity)
    #expect(waiting.map(\.body) == ["Rs 450 paid"])
    #expect(waiting.first?.destination == session.identity)

    mode.append("revoked")
    await #expect(throws: APIError.signedOut) {
        _ = try await submission.submit(sender: "HDFCBK", body: "Rs 9 paid", receivedAt: 8, using: test.client(session))
    }
    await #expect(throws: APIError.signedOut) {
        _ = try await submission.submit(sender: "HDFCBK", body: "Rs 9 paid", receivedAt: 8, using: test.client(nil))
    }
    #expect(try await test.group.spool.pending(for: session.identity).map(\.body) == ["Rs 450 paid"])
}
