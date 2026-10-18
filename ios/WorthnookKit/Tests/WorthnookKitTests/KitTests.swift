import Foundation
import Testing
@testable import WorthnookKit

@Test(arguments: Array(0..<16)) func compactMoneyVector(_ index: Int) throws {
    struct Vector: Decodable { let cases: [Case] }
    struct Case: Decodable { let minorUnits: Int; let currencyCode: String; let minorDigits: Int; let expected: Expected }
    struct Expected: Decodable { let webapp: String }
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let vectors = try JSONDecoder().decode(Vector.self, from: Data(contentsOf: root.appendingPathComponent("cross_runtime_vectors/money_compact.json")))
    let vector = vectors.cases[index]
    #expect(MoneyFormatter(currencyCode: vector.currencyCode, minorDigits: vector.minorDigits).formatCompact(vector.minorUnits) == vector.expected.webapp)
}

@Test func ledgerDateValidation() {
    #expect(LedgerDate(rawValue: "2024-02-29") != nil)
    #expect(LedgerDate(rawValue: "2025-02-29") == nil)
    #expect(LedgerDate(rawValue: "2025-13-01") == nil)
}

@Test func errorMapping() {
    let conflict = APIError.map(status: 409, data: Data(#"{"error":"Already claimed","code":"source_identity_conflict","transactionId":"row-1"}"#.utf8))
    guard case .conflict(let id) = conflict else { Issue.record("Wrong conflict mapping"); return }
    #expect(id == "row-1")
    let limit = APIError.map(status: 429, data: Data(#"{"error":"Slow down","code":"rate_limited"}"#.utf8), retryAfter: "37")
    guard case .rateLimited(let seconds) = limit else { Issue.record("Wrong rate-limit mapping"); return }
    #expect(seconds == 37)
}

@Test func cacheOrderingEvictionAndInvalidation() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let cache = ResponseCache(directory: directory, capacity: 2)
    let one = [URLQueryItem(name: "b", value: "2"), URLQueryItem(name: "a", value: "1")]
    let reordered = one.reversed().map { $0 }
    try await cache.store(Data("first".utf8), path: "transactions/search", query: one)
    #expect(try await cache.load(path: "transactions/search", query: reordered)?.body == Data("first".utf8))
    try await cache.store(Data("second".utf8), path: "users")
    try await cache.store(Data("third".utf8), path: "overview")
    #expect(try await cache.load(path: "transactions/search", query: one) == nil)
    try await cache.invalidate(pathPrefix: "users")
    #expect(try await cache.load(path: "users") == nil)
    #expect(try await cache.load(path: "overview")?.body == Data("third".utf8))
}

@Test func spoolRetainsFailuresAndDrainsOldest() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let spool = try EvidenceSpool(directory: directory)
    let person = SessionIdentity(server: ServerOrigin("https://money.example.org")!, userID: "person")
    try await spool.enqueue(sender: "BANK", body: "later", receivedAt: 2, for: person)
    try await spool.enqueue(sender: "BANK", body: "earlier", receivedAt: 1, for: person)
    let ordered = try await spool.pending(for: person)
    #expect(ordered.map(\.body) == ["earlier", "later"])
    try await spool.drain(for: person) { message in if message.body == "earlier" { throw APIError.unreachable } }
    let remaining = try await spool.pending(for: person)
    #expect(remaining.map(\.body) == ["earlier", "later"])
    #expect(remaining.map(\.attemptCount) == [1, 0])
    #expect(remaining.first?.lastError != nil)
    try await spool.drain(for: person) { _ in }
    #expect(try await spool.pending(for: person).isEmpty)
}

@Test func transactionEditsOnlyTheFieldsTheServerLists() throws {
    let url = try #require(Bundle.module.resourceURL).appendingPathComponent("Fixtures/transaction.json")
    let open = try JSONDecoder().decode(TransactionEnvelope.self, from: Data(contentsOf: url)).transaction
    #expect(open.canEdit("amountCents"))
    #expect(open.canEdit("notes"))
    var json = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    var row = try #require(json["transaction"] as? [String: Any])
    row["editableFields"] = ["notes", "bookingReference"]
    json["transaction"] = row
    let reconciled = try JSONDecoder().decode(TransactionEnvelope.self, from: JSONSerialization.data(withJSONObject: json)).transaction
    #expect(reconciled.canEdit("notes"))
    #expect(!reconciled.canEdit("amountCents"))
    row["editableFields"] = nil
    json["transaction"] = row
    let unlisted = try JSONDecoder().decode(TransactionEnvelope.self, from: JSONSerialization.data(withJSONObject: json)).transaction
    #expect(!unlisted.canEdit("notes"), "A row read without the list edits nothing")
}
