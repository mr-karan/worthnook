import Foundation
import Testing
@testable import WorthnookKit

private let users = #"{"users":[{"id":"user-1","name":"Asha","username":"asha"}],"currencyCode":"INR","minorDigits":2,"timezone":"Asia/Kolkata","aiEnabled":false}"#

@Test func cachedDataBelongsToOneSignIn() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(users) }
    let test = try TestGroup()
    let first = try await test.signIn(server)
    let firstClient = test.client(first)
    _ = try await firstClient.users()
    #expect(await firstClient.cached(Users.self, path: "users")?.value.users.first?.name == "Asha")
    let second = try await test.signIn(server)
    #expect(await test.client(second).cached(Users.self, path: "users") == nil)
    #expect(await firstClient.cached(Users.self, path: "users") == nil)
}

@Test func endedSessionLeavesNoReadableCache() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(users) }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let client = test.client(session)
    _ = try await client.users()
    let partition = test.store.partition(for: session.generation)
    try test.store.end(session.generation)
    #expect(await client.cached(Users.self, path: "users") == nil)
    let late = ResponseCache(directory: partition)
    await #expect(throws: (any Error).self) { try await late.store(Data(users.utf8), path: "users") }
    #expect(!FileManager.default.fileExists(atPath: partition.path))
}

@MainActor @Test func cachedFiguresStandInForAnOutageButNeverForAnEndedSession() async throws {
    let server = StubServer()
    let mode = Collected<String>()
    server.route { _ in
        switch mode.values.last {
        case "offline": .offline
        case "revoked": StubServer.json(#"{"error":"Not logged in.","code":"unauthorized"}"#, status: 401)
        default: StubServer.json(users)
        }
    }
    let test = try TestGroup()
    let session = try await test.signIn(server)
    let client = test.client(session)
    _ = try await client.users()
    let loader = CachedLoader(client: client)

    mode.append("offline")
    var offline: [LoadState<Users>] = []
    await loader.load(path: "users", refresh: { try await client.users() }) { offline.append($0) }
    #expect(offline.last?.staleAt != nil, "An outage shows the cached figures as stale")

    mode.append("revoked")
    var revoked: [LoadState<Users>] = []
    await loader.load(path: "users", refresh: { try await client.users() }) { revoked.append($0) }
    guard case .failed(.signedOut) = revoked.last else { Issue.record("Expected signed out, got \(String(describing: revoked.last))"); return }
    #expect(revoked.allSatisfy { $0.staleAt == nil })
}
