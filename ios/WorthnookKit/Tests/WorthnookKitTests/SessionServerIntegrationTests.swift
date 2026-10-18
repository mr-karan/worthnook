import Foundation
import SQLite3
import Testing
@testable import WorthnookKit

private let environment = ProcessInfo.processInfo.environment
private let devUsername = "dev"
private let devPassword = "devpassword"

@Suite(.serialized, .enabled(if: environment["WORTHNOOK_SESSION_TEST_URL"] != nil && environment["WORTHNOOK_SESSION_TEST_DB"] != nil))
struct SessionServerIntegrationTests {
    @Test func nativeSessionLifecycleAgainstTheRealServer() async throws {
        let server = try #require(ServerOrigin(environment["WORTHNOOK_SESSION_TEST_URL"] ?? "", allowsHTTP: true))
        let ledger = try Ledger(path: try #require(environment["WORTHNOOK_SESSION_TEST_DB"]))
        let test = try TestGroup(transport: .worthnook)
        let keysBefore = try ledger.count("SELECT count(*) FROM auth_api_keys")

        let session = try await test.store.signIn(server: server, username: devUsername, password: devPassword)
        #expect(session.user.username == devUsername)
        #expect(try ledger.count("SELECT count(*) FROM auth_api_keys") == keysBefore, "Signing in must not create an API key")
        let ended = Collected<Session>()
        let client = test.client(session) { ended.append($0) }
        #expect(try await client.users().users.contains { $0.id == session.user.id })

        let account = try #require(try await client.accounts().first { !$0.archived })
        let day = try #require(LedgerDate(rawValue: "2026-02-01"))
        let first = try await client.createTransaction(TransactionInput(accountId: account.id, amountCents: -1_234, date: day)).transaction
        let second = try await client.createTransaction(TransactionInput(accountId: account.id, amountCents: -5_678, date: day)).transaction
        let cookie = try #require(try test.store.cookie(for: session.generation))
        var originless = URLRequest(url: server.baseURL.appending(path: "api/v1/transactions/\(first.id)"))
        originless.httpMethod = "DELETE"
        originless.setValue("\(SessionCookie.name(for: server))=\(cookie.value)", forHTTPHeaderField: "Cookie")
        let (_, refused) = try await URLSession.worthnook.exchange(originless)
        #expect(refused.statusCode == 403, "A bodyless DELETE with a session cookie and no Origin is refused")
        #expect(try await client.deleteTransaction(first.id).deleted, "The same DELETE with the session's Origin succeeds")
        #expect(try await client.deleteTransaction(second.id).deleted)

        let aged = Date().addingTimeInterval(28 * 86_400)
        try ledger.run("UPDATE auth_sessions SET expires_at = ? WHERE user_id = ?", Int64(aged.timeIntervalSince1970 * 1_000), session.user.id)
        var record = try #require(try test.store.record(session.generation))
        record.cookie = SessionCookie(value: record.cookie.value, expiresAt: aged)
        #expect(try test.keychain.update(session.generation.uuidString, JSONEncoder().encode(record)))
        _ = try await client.users()
        let renewed = try #require(try test.store.cookie(for: session.generation))
        #expect(renewed.value == cookie.value, "Renewal keeps the cookie value")
        #expect(renewed.expiresAt > Date().addingTimeInterval(29.9 * 86_400), "The phone stores the renewed expiry")
        let serverExpiry = try ledger.count("SELECT max(expires_at) FROM auth_sessions WHERE user_id = '\(session.user.id)'")
        #expect(Double(serverExpiry) / 1_000 > Date().addingTimeInterval(29.9 * 86_400).timeIntervalSince1970, "The server renewed its row")

        try await signOutEverywhereFromABrowser(server)
        await #expect(throws: APIError.signedOut) { _ = try await client.users() }
        #expect(ended.values == [session])
        #expect(try test.store.current() == nil)
        #expect(!test.partitionExists(session))

        let again = try await test.store.signIn(server: server, username: devUsername, password: devPassword)
        let againCookie = try #require(try test.store.cookie(for: again.generation))
        #expect(try await test.store.signOut(again) == .revoked)
        #expect(try test.store.current() == nil)
        var replay = URLRequest(url: server.baseURL.appending(path: "api/v1/users/me"))
        replay.setValue("\(SessionCookie.name(for: server))=\(againCookie.value)", forHTTPHeaderField: "Cookie")
        let (_, dead) = try await URLSession.worthnook.exchange(replay)
        #expect(dead.statusCode == 401, "A signed-out cookie is refused by the server")
        #expect(SessionCookieEvidence(response: dead, server: server) == .deleted, "The server's refusal deletes the cookie")

        await #expect(throws: SignInError.wrongCredentials) {
            _ = try await test.store.signIn(server: server, username: devUsername, password: "not-the-password")
        }
        #expect(try test.keychain.accounts().isEmpty)
        #expect(try ledger.count("SELECT count(*) FROM auth_api_keys") == keysBefore)
    }

    private func signOutEverywhereFromABrowser(_ server: ServerOrigin) async throws {
        var login = URLRequest(url: server.baseURL.appending(path: "api/v1/auth/login"))
        login.httpMethod = "POST"
        login.setValue(server.serialized, forHTTPHeaderField: "Origin")
        login.setValue("application/json", forHTTPHeaderField: "Content-Type")
        login.httpBody = try JSONEncoder().encode(["username": devUsername, "password": devPassword])
        let (_, response) = try await URLSession.worthnook.exchange(login)
        guard case .issued(let browser) = SessionCookieEvidence(response: response, server: server) else {
            Issue.record("The browser login got no session cookie")
            return
        }
        var everywhere = URLRequest(url: server.baseURL.appending(path: "api/v1/auth/logout-everywhere"))
        everywhere.httpMethod = "POST"
        everywhere.setValue(server.serialized, forHTTPHeaderField: "Origin")
        everywhere.setValue("\(SessionCookie.name(for: server))=\(browser.value)", forHTTPHeaderField: "Cookie")
        everywhere.setValue("application/json", forHTTPHeaderField: "Content-Type")
        everywhere.httpBody = Data("{}".utf8)
        let (_, ended) = try await URLSession.worthnook.exchange(everywhere)
        #expect(ended.statusCode == 200)
    }
}

private final class Ledger {
    private var db: OpaquePointer?

    init(path: String) throws {
        guard sqlite3_open_v2(path, &db, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK else { throw Failure(message: "open \(path)") }
        sqlite3_busy_timeout(db, 5_000)
    }

    deinit { sqlite3_close(db) }

    struct Failure: Error { let message: String }

    func count(_ sql: String) throws -> Int64 {
        let statement = try prepare(sql)
        defer { sqlite3_finalize(statement) }
        guard sqlite3_step(statement) == SQLITE_ROW else { throw Failure(message: sql) }
        return sqlite3_column_int64(statement, 0)
    }

    func run(_ sql: String, _ millis: Int64, _ text: String) throws {
        let statement = try prepare(sql)
        defer { sqlite3_finalize(statement) }
        sqlite3_bind_int64(statement, 1, millis)
        sqlite3_bind_text(statement, 2, text, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
        guard sqlite3_step(statement) == SQLITE_DONE, sqlite3_changes(db) > 0 else { throw Failure(message: sql) }
    }

    private func prepare(_ sql: String) throws -> OpaquePointer? {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { throw Failure(message: sql) }
        return statement
    }
}
