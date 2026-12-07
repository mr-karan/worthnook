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
    #expect(LedgerDate(rawValue: "2026-12-01")! < LedgerDate(rawValue: "2026-12-09")!)
}

/// Every error fixture is a real server answer; the phone keeps the server's sentence.
@Test func errorMappingKeepsTheServersWords() {
    #expect(APIError.map(status: 400, data: fixture("error-validation"))
        == .validation("Invalid request: amountCents: must be a whole number",
                       [ValidationIssue(path: "amountCents", message: "Invalid input: expected int, received number")]))
    #expect(APIError.map(status: 409, data: fixture("error-conflict"))
        == .conflict("Category group still contains categories; move or delete them first"))
    #expect(APIError.map(status: 503, data: fixture("error-ai-unavailable")) == .aiUnavailable)
    #expect(APIError.map(status: 401, data: fixture("error-unauthorized")) == .signedOut)
    #expect(APIError.map(status: 429, data: Data(#"{"error":"Slow down","code":"rate_limited"}"#.utf8), retryAfter: "37") == .rateLimited(retryAfter: 37))
    #expect(APIError.map(status: 500, data: Data("not json".utf8)) == .server("The server answered HTTP 500.", status: 500))
    #expect(APIError.conflict("Category group still contains categories; move or delete them first").message.hasPrefix("Category group"))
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
    try await cache.store(Data("second".utf8), path: "bootstrap")
    try await cache.store(Data("third".utf8), path: "bills/summary")
    #expect(try await cache.load(path: "transactions/search", query: one) == nil)
    #expect(try await cache.load(path: "bills/summary")?.body == Data("third".utf8))
}
