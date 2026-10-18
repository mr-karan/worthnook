import Foundation
import Testing
@testable import WorthnookKit

private let users = #"{"users":[{"id":"user-1","name":"Asha","username":"asha"}],"currencyCode":"INR","minorDigits":2,"timezone":"Asia/Kolkata","aiEnabled":false}"#

@Test func everyRequestCarriesTheSessionCookieAndExactOriginAndNoKey() async throws {
    let server = StubServer(port: 8443)
    server.route { request in StubServer.json(request.method == "DELETE" ? #"{"deleted":true,"id":"row-1"}"# : users) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    server.forgetRequests()
    let client = test.client(session)
    _ = try await client.users()
    _ = try await client.deleteTransaction("row-1")
    #expect(server.requests.map { "\($0.method) \($0.url.absoluteString)" } == [
        "GET https://\(server.origin.host):8443/api/v1/users",
        "DELETE https://\(server.origin.host):8443/api/v1/transactions/row-1",
    ])
    for request in server.requests {
        #expect(request.header("Cookie") == "__Secure-worthnook.session_token=token-1.signature")
        #expect(request.header("Origin") == "https://\(server.origin.host):8443")
        #expect(request.header("x-api-key") == nil)
    }
}

@Test func unauthorizedEndsOnlyThisSessionAndStopsFurtherRequests() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(#"{"error":"Not logged in.","code":"unauthorized"}"#, status: 401) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let ended = Collected<Session>()
    let client = test.client(session) { ended.append($0) }
    await #expect(throws: APIError.signedOut) { _ = try await client.users() }
    #expect(ended.values == [session])
    #expect(try test.store.current() == nil)
    #expect(!test.partitionExists(session))
    server.forgetRequests()
    await #expect(throws: APIError.signedOut) { _ = try await client.users() }
    #expect(server.requests.isEmpty)
}

@Test func deletionCookieOnSuccessEndsTheSession() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(users, setCookie: "__Secure-worthnook.session_token=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict") }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    await #expect(throws: APIError.signedOut) { _ = try await test.client(session).users() }
    #expect(try test.store.current() == nil)
}

@Test func replacedCookieIsSentNextAndMalformedOneIsIgnored() async throws {
    let server = StubServer()
    let replies = Collected<String>()
    server.route { _ in
        replies.append("")
        switch replies.values.count {
        case 1: return StubServer.json(users, setCookie: "__Secure-worthnook.session_token=token-2.signature; Max-Age=2592000; Path=/; HttpOnly; Secure")
        case 2: return StubServer.json(users, setCookie: "__Secure-worthnook.session_token=stolen; Max-Age=2592000; Path=/; HttpOnly; Secure; Domain=evil.example")
        default: return StubServer.json(users)
        }
    }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    server.forgetRequests()
    let client = test.client(session)
    for _ in 0..<3 { _ = try await client.users() }
    #expect(server.requests.map { $0.header("Cookie") } == [
        "__Secure-worthnook.session_token=token-1.signature",
        "__Secure-worthnook.session_token=token-2.signature",
        "__Secure-worthnook.session_token=token-2.signature",
    ])
    #expect(try test.store.current() == session)
}

@Test func renewalMovesTheStoredExpiryForward() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(users, setCookie: "__Secure-worthnook.session_token=token-1.signature; Max-Age=5184000; Path=/; HttpOnly; Secure") }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let before = try #require(try test.store.cookie(for: session.generation)).expiresAt
    _ = try await test.client(session).users()
    let after = try #require(try test.store.cookie(for: session.generation)).expiresAt
    #expect(after.timeIntervalSince(before) > 29 * 86_400)
}

@Test func redirectIsNotFollowedAndTheCookieGoesNowhereElse() async throws {
    let server = StubServer()
    let elsewhere = StubServer()
    elsewhere.routeAll { _ in StubServer.json(users) }
    server.route { _ in .redirect(to: elsewhere.origin.baseURL.appending(path: "api/v1/users")) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    await #expect(throws: APIError.server("HTTP 302", status: 302)) { _ = try await test.client(session).users() }
    #expect(elsewhere.requests.isEmpty)
}

@Test func clientOfAReplacedSignInSendsNothing() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(users) }
    let test = try TestGroup()
    let old = try await test.signIn(server)
    let ended = Collected<Session>()
    let client = test.client(old) { ended.append($0) }
    _ = try await test.signIn(server)
    server.forgetRequests()
    await #expect(throws: APIError.signedOut) { _ = try await client.patchTransaction("row-1", changes: TransactionPatch()) }
    await #expect(throws: APIError.signedOut) { _ = try await test.client(nil).users() }
    #expect(server.requests.isEmpty)
    #expect(ended.values == [old])
}

@Test func unreadableStorageIsNotASignOut() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(users) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    _ = try test.keychain.update(session.generation.uuidString, Data("not a session".utf8))
    server.forgetRequests()
    let ended = Collected<Session>()
    await #expect(throws: APIError.storageUnavailable) { _ = try await test.client(session) { ended.append($0) }.users() }
    #expect(server.requests.isEmpty)
    #expect(ended.values.isEmpty)
    #expect(try test.keychain.accounts() == [session.generation.uuidString])
}

@Test func readResponseAfterTheSessionEndedIsDiscarded() async throws {
    let server = StubServer()
    let test = try TestGroup()
    let generation = Collected<UUID>()
    let store = test.store
    server.route { _ in
        if let ended = generation.values.first { try? store.end(ended) }
        return StubServer.json(users)
    }
    let session = try await test.signIn(server)
    generation.append(session.generation)
    let client = test.client(session)
    await #expect(throws: APIError.signedOut) { _ = try await client.users() }
    #expect(await client.cached(Users.self, path: "users") == nil)
    #expect(!test.partitionExists(session))
}

@Test func writeResponseAfterTheSessionEndedIsReturnedUnchanged() async throws {
    let server = StubServer()
    let test = try TestGroup()
    let generation = Collected<UUID>()
    let store = test.store
    server.route { _ in
        if let ended = generation.values.first { try? store.end(ended) }
        return StubServer.json(#"{"transaction":{"id":"row-1","accountId":"a","categoryId":null,"payeeName":null,"amountCents":-1,"date":"2026-02-01","occurredAt":null,"notes":null,"cleared":false,"reconciled":false,"origin":"manual","originRef":null,"transferAccountId":null,"transferGroupId":null,"createdAt":1,"updatedAt":1}}"#)
    }
    let session = try await test.signIn(server)
    generation.append(session.generation)
    let acknowledgement = try await test.client(session).patchTransaction("row-1", changes: TransactionPatch())
    #expect(acknowledgement.transaction.id == "row-1")
    #expect(!test.partitionExists(session))
}

@Test func writeCommittedBeforeStorageBecameUnreadableIsReturned() async throws {
    let server = StubServer()
    let test = try TestGroup()
    let created = try Data(contentsOf: Bundle.module.resourceURL!.appendingPathComponent("Fixtures/create-transaction.json"))
    let generation = Collected<UUID>()
    let keychain = test.keychain
    server.route { request in
        if request.method == "POST", let signedIn = generation.values.first {
            _ = try? keychain.update(signedIn.uuidString, Data("not a session".utf8))
        }
        return .reply(StubServer.Reply(status: 201, body: created))
    }
    let session = try await test.signIn(server)
    generation.append(session.generation)
    server.forgetRequests()
    let client = test.client(session)
    let input = TransactionInput(accountId: "10032bca-8e82-587b-854c-e302d8379840", amountCents: -1_234, date: try #require(LedgerDate(rawValue: "2026-02-01")))
    let envelope = try await client.createTransaction(input)
    #expect(envelope.transaction.id == (try JSONDecoder().decode(TransactionEnvelope.self, from: created).transaction.id))
    #expect(server.requests.map(\.method) == ["POST"])
    await #expect(throws: APIError.storageUnavailable) { _ = try await client.users() }
    #expect(server.requests.map(\.method) == ["POST"])
}

@Test func failedKeychainDeleteOnUnauthorizedIsStorageUnavailableNotASignOut() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(#"{"error":"Not logged in.","code":"unauthorized"}"#, status: 401) }
    let test = try TestGroup(deleteStatus: errSecInteractionNotAllowed)
    let session = try await test.signIn(server)
    let ended = Collected<Session>()
    await #expect(throws: APIError.storageUnavailable) { _ = try await test.client(session) { ended.append($0) }.users() }
    #expect(ended.values.isEmpty)
    #expect(try test.store.current() == session)
    #expect(test.partitionExists(session))

    let reopened = try test.reopened()
    await #expect(throws: APIError.signedOut) { _ = try await APIClient(session: session, group: reopened) { ended.append($0) }.users() }
    #expect(ended.values == [session])
    #expect(try reopened.sessions.current() == nil)
    #expect(try test.keychain.accounts().isEmpty)
    #expect(!test.partitionExists(session))
}

@Test func pinnedClientNeverActsForTheNextSignIn() async throws {
    let server = StubServer()
    let logins = Collected<Int>()
    server.routeAll { request in
        switch request.url.path {
        case "/api/v1/auth/status": return StubServer.json(#"{"loginEnabled":true,"setupRequired":false}"#)
        case "/api/v1/auth/login":
            logins.append(logins.values.count)
            guard logins.values.count > 1 else { return .reply(StubServer.login()) }
            var second = StubServer.login(cookieValue: "token-b.signature")
            second.body = Data(#"{"user":{"id":"user-2","name":"Bala","username":"bala"}}"#.utf8)
            return .reply(second)
        default: return StubServer.json(#"{"transaction":{"id":"row-1","accountId":"a","categoryId":null,"payeeName":null,"amountCents":-1,"date":"2026-02-01","occurredAt":null,"notes":null,"cleared":false,"reconciled":false,"origin":"manual","originRef":null,"transferAccountId":null,"transferGroupId":null,"createdAt":1,"updatedAt":1}}"#)
        }
    }
    let test = try TestGroup()
    let first = try await test.signIn(server)
    let client = test.client(first)
    _ = try await client.patchTransaction("row-1", changes: TransactionPatch())
    let second = try await test.signIn(server)
    #expect(second.user.id == "user-2")
    server.forgetRequests()
    await #expect(throws: APIError.signedOut) { _ = try await client.patchTransaction("row-2", changes: TransactionPatch()) }
    #expect(try client.userID() == "user-1")
    #expect(server.requests.isEmpty)
}
