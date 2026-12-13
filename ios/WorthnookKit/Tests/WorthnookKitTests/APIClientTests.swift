import Foundation
import Testing
@testable import WorthnookKit

private func json(_ data: Data?) -> [String: Any] {
    (data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
}

@Test func loginStoresTheTokenAndEveryRequestSendsItAsBearer() async throws {
    let server = StubServer()
    server.route { request in
        request.url.path == "/api/v1/bootstrap" ? StubServer.fixtureReply("bootstrap") : StubServer.json("{}", status: 404)
    }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    #expect(session.owner.username == "asha")
    #expect(try test.store.current() == session)
    let login = try #require(server.requests.first { $0.url.path == "/api/v1/auth/login" })
    #expect(json(login.body)["username"] as? String == "asha")
    #expect(login.header("Authorization") == nil)

    let launch = try await test.client(session).bootstrap()
    #expect(launch.budget.month == launch.month)
    let read = try #require(server.requests.last)
    #expect(read.header("Authorization") == "Bearer \(StubServer.token)")
    #expect(read.header("Cookie") == nil)
    #expect(await test.client(session).cached(Bootstrap.self, path: "bootstrap") != nil, "A read is the next cold launch's cache")
}

@Test func setupClaimsTheServerAndAWrongPasswordIsRefused() async throws {
    let server = StubServer()
    server.routeAll { request in
        switch request.url.path {
        case "/api/v1/auth/status": StubServer.fixtureReply("auth-status-setup")
        case "/api/v1/auth/setup": .reply(StubServer.Reply(status: 201, body: Data(#"{"token":"new","user":{"id":"owner","username":"asha","name":"Asha"}}"#.utf8)))
        case "/api/v1/auth/login": StubServer.fixtureReply("error-invalid-credentials", status: 401)
        default: StubServer.json("{}", status: 404)
        }
    }
    let test = try TestGroup()
    #expect(try await test.store.status(server: server.origin).setupRequired)
    let session = try await test.store.setUp(server: server.origin, username: "asha", name: "Asha", password: "correct horse")
    let setup = try #require(server.requests.first { $0.url.path == "/api/v1/auth/setup" })
    #expect(json(setup.body)["name"] as? String == "Asha")
    #expect(try test.store.token(for: session.generation) == "new")
    await #expect(throws: SignInError.wrongCredentials) {
        try await test.store.signIn(server: server.origin, username: "asha", password: "nope")
    }
    #expect(try test.store.current() == session, "A failed login keeps the session that worked")
}

@Test func setupAnswersAreMappedToSignInErrors() async throws {
    let server = StubServer()
    server.routeAll { request in
        let body = json(request.body)
        return body["username"] as? String == "taken"
            ? StubServer.json(#"{"error":"This server already has an owner.","code":"already_setup"}"#, status: 409)
            : StubServer.json(#"{"error":"Invalid request: password: Too small","code":"validation_failed"}"#, status: 400)
    }
    let test = try TestGroup()
    await #expect(throws: SignInError.alreadySetUp) {
        try await test.store.setUp(server: server.origin, username: "taken", name: nil, password: "correct horse")
    }
    await #expect(throws: SignInError.invalid("Invalid request: password: Too small")) {
        try await test.store.setUp(server: server.origin, username: "asha", name: nil, password: "short")
    }
}

@Test func a401EndsTheSessionOnThePhone() async throws {
    let server = StubServer()
    server.route { _ in StubServer.fixtureReply("error-unauthorized", status: 401) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let ended = Collected<Session>()
    let client = test.client(session) { ended.append($0) }
    await #expect(throws: APIError.signedOut) { try await client.bootstrap() }
    #expect(try test.store.current() == nil)
    #expect(ended.values == [session])
    #expect(!test.partitionExists(session))
}

@Test func aWriteInvalidatesTheCacheAndMarkPaidCarriesItsRetryKey() async throws {
    let server = StubServer()
    server.route { request in
        switch (request.method, request.url.path) {
        case ("GET", "/api/v1/bootstrap"): StubServer.fixtureReply("bootstrap")
        case ("POST", let path) where path.hasSuffix("/mark-paid"): StubServer.fixtureReply("mark-paid", status: 201)
        default: StubServer.json("{}", status: 404)
        }
    }
    let test = try TestGroup()
    let client = test.client(try await test.signIn(server))
    _ = try await client.bootstrap()
    #expect(await client.cached(Bootstrap.self, path: "bootstrap") != nil)
    let key = UUID()
    let paid = try await client.markBillPaid("bill-1", dueDate: LedgerDate(rawValue: "2026-12-08")!, retryKey: key)
    #expect(paid.transaction.recurrenceId == paid.bill.id)
    let write = try #require(server.requests.last)
    #expect(write.url.path == "/api/v1/bills/bill-1/mark-paid")
    #expect(json(write.body)["id"] as? String == key.uuidString.lowercased())
    #expect(json(write.body)["dueDate"] as? String == "2026-12-08")
    #expect(await client.cached(Bootstrap.self, path: "bootstrap") == nil)
}

@Test func refusalsCarryTheServersSentence() async throws {
    let server = StubServer()
    server.route { request in
        request.url.path == "/api/v1/category-groups/g1" ? StubServer.fixtureReply("error-conflict", status: 409)
            : StubServer.fixtureReply("error-ai-unavailable", status: 503)
    }
    let test = try TestGroup()
    let client = test.client(try await test.signIn(server))
    await #expect(throws: APIError.conflict("Category group still contains categories; move or delete them first")) {
        try await client.deleteGroup("g1")
    }
    await #expect(throws: APIError.aiUnavailable) { try await client.parse("450 swiggy") }
    #expect(try test.store.current() != nil, "A refusal is not a sign-out")
}

@Test func signOutForgetsThePhoneFirstThenRevokesWithBearer() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(#"{"ok":true}"#) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    #expect(try await test.store.signOut(session) == .revoked)
    #expect(try test.store.current() == nil)
    let logout = try #require(server.requests.last)
    #expect(logout.url.path == "/api/v1/auth/logout")
    #expect(logout.header("Authorization") == "Bearer \(StubServer.token)")

    let offline = StubServer()
    offline.route { _ in .offline }
    let again = try await test.signIn(offline)
    #expect(try await test.store.signOut(again) == .endedOnThisPhoneOnly)
    #expect(try test.store.current() == nil)
}

@Test func unreachableServerIsNotWrongCredentials() async throws {
    let server = StubServer()
    server.routeAll { _ in .offline }
    let test = try TestGroup()
    await #expect(throws: SignInError.unreachable) { try await test.signIn(server) }
}

@Test func searchAndDraftsLeaveOnlyTheColdLaunchCached() async throws {
    let server = StubServer()
    server.route { request in
        switch request.url.path {
        case "/api/v1/bootstrap": StubServer.fixtureReply("bootstrap")
        case "/api/v1/transactions/search": StubServer.fixtureReply("search")
        case "/api/v1/ai/parse":
            StubServer.json(#"{"amountCents":15000,"isIncome":false,"date":"2026-12-06","confidence":0.9,"confidenceLevel":"high","amountGrounding":"grounded"}"#)
        default: StubServer.json("{}", status: 404)
        }
    }
    let test = try TestGroup()
    let client = test.client(try await test.signIn(server))
    _ = try await client.bootstrap()
    var query = SearchQuery()
    query.query = "coffee"
    _ = try await client.search(query)
    let result = await client.cached(SearchPage.self, path: "transactions/search", query: query.parameters)
    #expect(result == nil, "No screen reads transaction searches from disk")
    _ = try await client.parse("Coffee 150")
    let cached = await client.cached(Bootstrap.self, path: "bootstrap")
    #expect(cached != nil, "An unsaved Quick Log draft leaves the ledger untouched")
}

@Test func unavailableLedgerIsNotAnAISetupError() {
    #expect(APIError.map(status: 503, data: Data(#"{"error":"Maintenance"}"#.utf8)) == .server("Maintenance", status: 503))
}

@Test func aCommittedWriteWithANewerResponseShapeStillInvalidatesOlderFigures() async throws {
    let server = StubServer()
    server.route { request in
        request.method == "GET" ? StubServer.fixtureReply("bootstrap") : StubServer.json("{}", status: 201)
    }
    let test = try TestGroup()
    let client = test.client(try await test.signIn(server))
    let launch = try await client.bootstrap()
    await #expect(throws: APIError.incompatibleResponse) {
        try await client.markBillPaid("bill", dueDate: launch.today, retryKey: UUID())
    }
    let cached = await client.cached(Bootstrap.self, path: "bootstrap")
    #expect(cached == nil)
}

@Test func fundingSourceUsesOmissionForSuggestionAndNullForUnassigned() throws {
    func fields(_ source: FundingSource) throws -> [String: Any] {
        try json(JSONEncoder().encode(PlanScenario.cover(categoryId: "groceries", amountCents: 100, source: source)))
    }
    #expect(try fields(.suggested)["fromCategoryId"] == nil)
    #expect(try fields(.ready)["fromCategoryId"] is NSNull)
    #expect(try fields(.category("coffee"))["fromCategoryId"] as? String == "coffee")
}
