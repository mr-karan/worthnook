import Foundation
import Testing
@testable import WorthnookKit

private func signedIn(_ routes: @escaping @Sendable (StubServer.Recorded) -> StubServer.Outcome) async throws -> (StubServer, TestGroup, Session) {
    let server = StubServer()
    server.route(routes)
    let test = try TestGroup()
    let session = try await test.signIn(server)
    server.forgetRequests()
    return (server, test, session)
}

@Test func queryPlusIsPercentEncodedForPayeeNames() async throws {
    let (server, test, session) = try await signedIn { _ in StubServer.json(#"{"transactions":[],"nextCursor":null}"#) }
    var query = SearchQuery()
    query.query = "A+B Stores"
    _ = try await test.client(session).search(query)
    let url = try #require(server.requests.last?.url)
    #expect(url.absoluteString.contains("query=A%2BB"))
}

@Test func successfulWriteInvalidatesEvenWhenResponseCannotDecode() async throws {
    let (_, test, session) = try await signedIn { request in
        request.method == "GET" ? StubServer.json(#"{"transactions":[],"nextCursor":null}"#) : StubServer.json("invalid JSON")
    }
    let client = test.client(session)
    let cache = ResponseCache(directory: test.store.partition(for: session.generation))
    try await cache.store(Data("stale".utf8), path: "transactions/search")
    await #expect(throws: APIError.incompatibleResponse) { _ = try await client.patchTransaction("row", changes: TransactionPatch()) }
    #expect(try await cache.load(path: "transactions/search") == nil)
}

@Test func olderServerShapeIsIncompatibleNotUnreachable() async throws {
    // A server from before `spending` existed answers 200 with a body this app cannot read.
    let (_, test, session) = try await signedIn { _ in StubServer.json(#"{"currencyCode":"INR","month":"2026-10"}"#) }
    let client = test.client(session)
    await #expect(throws: APIError.incompatibleResponse) { _ = try await client.standing() }
    let states = Collected<String>()
    await CachedLoader(client: client).load(path: "standing", refresh: { try await client.standing() }) { state in
        switch state {
        case .failed(let error): states.append("failed \(error)")
        case .loaded: states.append("loaded")
        case .loading: states.append("loading")
        }
    }
    #expect(states.values.last == "failed incompatibleResponse")
}

@Test func cancelledRequestRemainsCancellation() async throws {
    let (_, test, session) = try await signedIn { _ in .cancelled }
    await #expect(throws: CancellationError.self) {
        _ = try await test.client(session).health()
    }
}

@Test func evidenceDrainInvalidatesCaptureAndLedgerCaches() async throws {
    let (_, test, session) = try await signedIn { _ in StubServer.json(#"{"capture":null,"ignored":true}"#) }
    let cache = ResponseCache(directory: test.store.partition(for: session.generation))
    for path in ["captures", "captures/message", "transactions/search"] {
        try await cache.store(Data("stale".utf8), path: path)
    }
    try await test.group.spool.enqueue(sender: "BANK", body: "Rs 123 paid", receivedAt: 1, for: session.identity)
    try await EvidenceDrain.drain(test.group.spool, using: test.client(session))
    #expect(try await test.group.spool.pending(for: session.identity).isEmpty)
    for path in ["captures", "captures/message", "transactions/search"] {
        #expect(try await cache.load(path: path) == nil)
    }
}

private func fixtureTransaction() throws -> Transaction {
    let data = try Data(contentsOf: Bundle.module.resourceURL!.appendingPathComponent("Fixtures/transaction.json"))
    return try JSONDecoder().decode(TransactionEnvelope.self, from: data).transaction
}

@Test func voiceNoteTravelsAsBase64AndReturnsOnlyTheTranscript() async throws {
    let (server, test, session) = try await signedIn { _ in StubServer.json(#"{"transcript":"chai twenty rupees cash"}"#) }
    let audio = Data([0x00, 0x01, 0xFE, 0xFF])
    let transcript = try await test.client(session).transcribe(audio, format: .m4a)
    #expect(transcript == "chai twenty rupees cash")
    let request = try #require(server.requests.last)
    #expect(request.method == "POST")
    #expect(request.url.path == "/api/v1/ai/transcribe")
    let body = try #require(request.body.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: String] })
    #expect(body == ["audioBase64": audio.base64EncodedString(), "format": "m4a"])
}

@Test func voiceNotesOffOnTheServerIsUnavailableNotAFailure() async throws {
    let (_, test, session) = try await signedIn { _ in
        StubServer.json(#"{"error":"Voice notes are not configured on this server.","code":"transcription_unavailable"}"#, status: 503)
    }
    await #expect(throws: APIError.aiUnavailable) { _ = try await test.client(session).transcribe(Data([1]), format: .wav) }
}

@Test func householdFromAServerWithoutVoiceHasNoVoice() throws {
    let users = try JSONDecoder().decode(Users.self, from: Data(#"{"users":[],"currencyCode":"INR","minorDigits":2,"timezone":"Asia/Kolkata","aiEnabled":true}"#.utf8))
    #expect(users.voiceEnabled == nil)
}
