import Foundation
import Testing
@testable import WorthnookKit

@Test func signInPostsOnlyTheCredentialsWithTheExactOrigin() async throws {
    let server = StubServer(port: 8443)
    server.route { _ in .reply(StubServer.Reply()) }
    let test = try TestGroup()
    let session = try await test.signIn(server)

    #expect(server.requests.map { "\($0.method) \($0.url.path)" } == ["GET /api/v1/auth/status", "POST /api/v1/auth/login"])
    let login = try #require(server.requests.last)
    #expect(login.url.absoluteString == "https://\(server.origin.host):8443/api/v1/auth/login")
    #expect(login.header("Origin") == "https://\(server.origin.host):8443")
    #expect(login.header("Cookie") == nil)
    #expect(login.header("x-api-key") == nil)
    let sent = try #require(login.body)
    let body = try #require(JSONSerialization.jsonObject(with: sent) as? [String: String])
    #expect(body == ["username": "asha", "password": "correct horse"])

    #expect(session.user.id == "user-1")
    #expect(session.identity == SessionIdentity(server: server.origin, userID: "user-1"))
    #expect(try test.store.current() == session)
    #expect(test.partitionExists(session))
    let stored = try #require(try test.keychain.read(session.generation.uuidString))
    #expect(stored.range(of: Data("correct horse".utf8)) == nil, "The password must not be stored")
    #expect(try test.keychain.accounts() == [session.generation.uuidString])
}

@Test func secondSignInReplacesTheFirstAndItsCache() async throws {
    let server = StubServer()
    server.route { _ in .reply(StubServer.Reply()) }
    let test = try TestGroup()
    let first = try await test.signIn(server)
    let second = try await test.signIn(server)
    #expect(first != second)
    #expect(try test.keychain.accounts() == [second.generation.uuidString])
    #expect(!test.partitionExists(first))
    #expect(test.partitionExists(second))
    #expect(try test.store.current() == second)
}

@Test func refusedSignInStoresNothing() async throws {
    let cases: [(StubServer.Outcome, SignInError)] = [
        (StubServer.json(#"{"error":"Wrong","code":"invalid_credentials"}"#, status: 401), .wrongCredentials),
        (.reply(StubServer.Reply(status: 429, headers: ["Retry-After": "37"], body: Data(#"{"error":"Slow","code":"rate_limited"}"#.utf8))), .rateLimited(retryAfter: 37)),
        (StubServer.json(#"{"error":"No","code":"origin_refused"}"#, status: 403), .originRefused),
        (StubServer.json(StubServer.user), .incompatibleServer),
        (.reply(StubServer.login(attributes: "Max-Age=2592000; Path=/; HttpOnly; Secure; Domain=evil.example")), .incompatibleServer),
        (.reply(StubServer.login(attributes: "Max-Age=2592000; Path=/; Secure")), .incompatibleServer),
        (.reply(StubServer.login(cookieValue: "", attributes: "Max-Age=0; Path=/; HttpOnly; Secure")), .incompatibleServer),
        (.redirect(to: URL(string: "https://elsewhere.example.test/login")!), .incompatibleServer),
        (.offline, .unreachable),
    ]
    for (outcome, expected) in cases {
        let server = StubServer()
        server.routeAll { request in
            request.url.path == "/api/v1/auth/status" ? StubServer.json(#"{"loginEnabled":true,"setupRequired":false}"#) : outcome
        }
        let test = try TestGroup()
        await #expect(throws: expected) { _ = try await test.signIn(server) }
        #expect(try test.keychain.accounts().isEmpty)
        #expect(try test.store.current() == nil)
    }
}

@Test func serverThatCannotSignInIsExplainedBeforeAnyPasswordIsSent() async throws {
    for (status, expected) in [(#"{"loginEnabled":true,"setupRequired":true}"#, SignInError.setupRequired),
                               (#"{"loginEnabled":false,"setupRequired":false}"#, .loginDisabled)] {
        let server = StubServer()
        server.routeAll { _ in StubServer.json(status) }
        let test = try TestGroup()
        await #expect(throws: expected) { _ = try await test.signIn(server) }
        #expect(server.requests.map(\.url.path) == ["/api/v1/auth/status"])
    }
}

@Test func endingAnOldSignInLeavesTheNewOneAlone() async throws {
    let server = StubServer()
    server.route { _ in .reply(StubServer.Reply()) }
    let test = try TestGroup()
    let old = try await test.signIn(server)
    let new = try await test.signIn(server)
    try test.store.end(old.generation)
    #expect(try test.store.current() == new)
    #expect(test.partitionExists(new))
}

@Test func lateCookieWriteCannotReviveAnEndedSession() async throws {
    let server = StubServer()
    server.route { _ in .reply(StubServer.Reply()) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    try test.store.end(session.generation)
    test.store.apply(SessionCookie(value: "late", expiresAt: .distantFuture), to: session.generation)
    #expect(try test.keychain.accounts().isEmpty)
    #expect(try test.store.current() == nil)
}

@Test func renewalKeepsTheLaterExpiryAndANewValueReplacesTheOld() async throws {
    let server = StubServer()
    server.route { _ in .reply(StubServer.Reply()) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let issued = try #require(try test.store.cookie(for: session.generation))
    test.store.apply(SessionCookie(value: issued.value, expiresAt: issued.expiresAt.addingTimeInterval(-60)), to: session.generation)
    #expect(try test.store.cookie(for: session.generation) == issued)
    let later = SessionCookie(value: issued.value, expiresAt: issued.expiresAt.addingTimeInterval(86_400))
    test.store.apply(later, to: session.generation)
    #expect(try test.store.cookie(for: session.generation) == later)
    let rotated = SessionCookie(value: "token-2.signature", expiresAt: issued.expiresAt)
    test.store.apply(rotated, to: session.generation)
    #expect(try test.store.cookie(for: session.generation) == rotated)
}

@Test func expiredSessionIsEndedWhenRead() async throws {
    let server = StubServer()
    server.routeAll { request in
        request.url.path == "/api/v1/auth/status"
            ? StubServer.json(#"{"loginEnabled":true,"setupRequired":false}"#)
            : .reply(StubServer.login(attributes: "Max-Age=1; Path=/; HttpOnly; Secure"))
    }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    try await Task.sleep(for: .milliseconds(1_200))
    #expect(try test.store.current() == nil)
    #expect(try test.keychain.accounts().isEmpty)
    #expect(!test.partitionExists(session))
}

@Test func signOutForgetsLocallyThenRevokesWithCookieAndOrigin() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(#"{"ok":true}"#, setCookie: "__Secure-worthnook.session_token=; Max-Age=0; Path=/; HttpOnly; Secure") }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    server.forgetRequests()
    #expect(try await test.store.signOut(session) == .revoked)
    let logout = try #require(server.requests.first)
    #expect(server.requests.count == 1)
    #expect(logout.url.path == "/api/v1/auth/logout")
    #expect(logout.header("Cookie") == "__Secure-worthnook.session_token=token-1.signature")
    #expect(logout.header("Origin") == server.origin.serialized)
    #expect(logout.header("x-api-key") == nil)
    #expect(try test.store.current() == nil)
    #expect(!test.partitionExists(session))
}

@Test func offlineSignOutStillForgetsButDoesNotClaimRevocation() async throws {
    let server = StubServer()
    server.route { _ in .offline }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    #expect(try await test.store.signOut(session) == .endedOnThisPhoneOnly)
    #expect(try test.store.current() == nil)
    #expect(try test.keychain.accounts().isEmpty)
}

@Test func twoStoredSessionsAreInconsistentUntilRemoved() throws {
    let test = try TestGroup()
    let record = Data("{}".utf8)
    try test.keychain.add(UUID().uuidString, record)
    try test.keychain.add(UUID().uuidString, record)
    #expect(throws: SessionStoreError.storageInconsistent) { _ = try test.store.current() }
    try test.store.removeAll()
    #expect(try test.store.current() == nil)
}

@Test func launchCleanupKeepsOnlyTheCurrentPartition() async throws {
    let server = StubServer()
    server.route { _ in .reply(StubServer.Reply()) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let root = test.store.cacheRoot
    try Data("legacy".utf8).write(to: root.appending(path: "index.json"))
    try FileManager.default.createDirectory(at: root.appending(path: UUID().uuidString), withIntermediateDirectories: true)
    test.store.removeCache(except: session.generation)
    #expect(try FileManager.default.contentsOfDirectory(atPath: root.path) == [session.generation.uuidString])
}

@Test func expiredSessionStaysUnusableWhenItsDeleteFails() async throws {
    let server = StubServer()
    server.routeAll { request in
        request.url.path == "/api/v1/auth/status"
            ? StubServer.json(#"{"loginEnabled":true,"setupRequired":false}"#)
            : .reply(StubServer.login(attributes: "Max-Age=1; Path=/; HttpOnly; Secure"))
    }
    let test = try TestGroup(deleteStatus: errSecInteractionNotAllowed)
    let session = try await test.signIn(server)
    try await Task.sleep(for: .milliseconds(1_200))
    #expect(try test.store.current() == nil)
    await #expect(throws: APIError.signedOut) { _ = try await test.client(session).users() }
    #expect(try test.keychain.accounts() == [session.generation.uuidString])
}

@Test func failedKeychainDeleteKeepsTheSessionAndItsCache() async throws {
    let server = StubServer()
    server.route { _ in .reply(StubServer.Reply()) }
    let test = try TestGroup(deleteStatus: errSecInteractionNotAllowed)
    let session = try await test.signIn(server)
    #expect(throws: SessionStoreError.storageUnavailable) { try test.store.end(session.generation) }
    #expect(try test.store.current() == session)
    #expect(test.partitionExists(session))
}

@Test func missingPartitionIsRestoredOnlyForTheStoredSession() async throws {
    let server = StubServer()
    let users = #"{"users":[{"id":"user-1","name":"Asha","username":"asha"}],"currencyCode":"INR","minorDigits":2,"timezone":"Asia/Kolkata","aiEnabled":false}"#
    server.route { _ in StubServer.json(users) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    try FileManager.default.removeItem(at: test.store.partition(for: session.generation))
    try test.store.restorePartition(of: session)
    let client = test.client(session)
    _ = try await client.users()
    #expect(await client.cached(Users.self, path: "users")?.value.users.first?.name == "Asha")

    try test.store.end(session.generation)
    try test.store.restorePartition(of: session)
    #expect(!test.partitionExists(session))
}
