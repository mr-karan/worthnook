import Foundation
import Testing
@testable import WorthnookKit

@Test func cacheEvictsLeastRecentlyUsedAt301() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let cache = ResponseCache(directory: directory)
    for index in 0..<300 { try await cache.store(Data(String(index).utf8), path: "transactions/\(index)") }
    _ = try await cache.load(path: "transactions/0")
    try await cache.store(Data("new".utf8), path: "transactions/new")
    #expect(try await cache.load(path: "transactions/1") == nil)
    #expect(try await cache.load(path: "transactions/0")?.body == Data("0".utf8))
    #expect(try await cache.load(path: "transactions/new")?.body == Data("new".utf8))
}

@Test func cacheInvalidatesOnlyRequestedPath() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let cache = ResponseCache(directory: directory)
    try await cache.store(Data("row".utf8), path: "transactions/search")
    try await cache.store(Data("separate".utf8), path: "transactions-extra")
    try await cache.invalidate(pathPrefix: "transactions")
    #expect(try await cache.load(path: "transactions/search") == nil)
    #expect(try await cache.load(path: "transactions-extra")?.body == Data("separate".utf8))
}

private let person = SessionIdentity(server: ServerOrigin("https://money.example.org")!, userID: "p1")

@Test func spoolFlagsRepeatedFailuresWithoutDroppingEvidence() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let spool = try EvidenceSpool(directory: directory)
    try await spool.enqueue(sender: "BANK", body: "persistent", receivedAt: 1, for: person)
    for _ in 0..<10 { try await spool.drain(for: person) { _ in throw Failure.offline } }
    let remaining = try await spool.pending(for: person)
    #expect(remaining.count == 1)
    #expect(remaining[0].attemptCount == 10)
    #expect(remaining[0].flagged)
    let aged = EvidenceSpool.Message(id: UUID(), sender: "BANK", body: "old", receivedAt: 1, capturedBy: "p1", server: person.server, createdAt: Date().addingTimeInterval(-31 * 86400), attemptCount: 0, lastError: nil)
    #expect(aged.flagged)
}
private enum Failure: Error { case offline }
@Test func permanentEvidenceRejectionDoesNotBlockNewerCapture() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let spool = try EvidenceSpool(directory: directory)
    try await spool.enqueue(sender: "BANK", body: "", receivedAt: 1, for: person)
    try await spool.enqueue(sender: "BANK", body: "valid newer", receivedAt: 2, for: person)
    try await spool.drain(for: person) { message in
        if message.body.isEmpty { throw APIError.validation([]) }
    }
    let pending = try await spool.pending(for: person)
    #expect(pending.map(\.body) == [""])
    #expect(pending.first?.attemptCount == 1)
    #expect(pending.first?.lastError != nil)
}


@Test(arguments: [0, 3]) func formatterRespectsHouseholdMinorDigits(_ digits: Int) {
    let formatter = MoneyFormatter(currencyCode: digits == 0 ? "JPY" : "KWD", minorDigits: digits)
    #expect(formatter.formatSigned(-1234).hasPrefix("-"))
    #expect(formatter.format(1234).contains(digits == 0 ? "1,234" : "1.234"))
}

@Test func strictMajorUnitParserRejectsMalformedGroupingAndScale() {
    let usd = MoneyFormatter(currencyCode: "USD", minorDigits: 2)
    #expect(usd.minorUnits(fromMajor: " 1,234.50 ") == 123_450)
    #expect(usd.minorUnits(fromMajor: "123,45") == nil)
    #expect(usd.minorUnits(fromMajor: "1,23,456.50") == nil)
    #expect(usd.minorUnits(fromMajor: "1234.567") == nil)
    #expect(usd.minorUnits(fromMajor: "12.3.4") == nil)
    #expect(usd.minorUnits(fromMajor: "12 xyz") == nil)
    #expect(usd.minorUnits(fromMajor: "-12") == nil)
    #expect(usd.minorUnits(fromMajor: String(Int.max) + "0") == nil)
    let inr = MoneyFormatter(currencyCode: "INR", minorDigits: 2)
    #expect(inr.minorUnits(fromMajor: "1,23,456.50") == 12_345_650)
    #expect(inr.minorUnits(fromMajor: "12,34,567.89") == 123_456_789)
    #expect(inr.minorUnits(fromMajor: "1,234,567") == nil)
    #expect(MoneyFormatter(currencyCode: "JPY", minorDigits: 0).minorUnits(fromMajor: "1,234") == 1_234)
    #expect(MoneyFormatter(currencyCode: "JPY", minorDigits: 0).minorUnits(fromMajor: "1.0") == nil)
    #expect(MoneyFormatter(currencyCode: "KWD", minorDigits: 3).minorUnits(fromMajor: "1,234.5") == 1_234_500)
}

@Test func searchSendsOneRepeatableNamePerFilter() {
    var query = SearchQuery()
    query.accountId = ["a1", "a2"]
    query.categoryId = ["food"]
    query.uncategorised = "true"
    #expect(query.parameters.filter { $0.name == "accountId" }.map(\.value) == ["a1", "a2"])
    #expect(query.parameters.filter { $0.name == "categoryId" }.map(\.value) == ["food"])
    #expect(query.parameters.allSatisfy { !["filterAccountId", "filterCategoryId", "filterUncategorised"].contains($0.name) })
}

@Test func searchFilterAndCommandBodiesNeverContainForce() throws {
    var query = SearchQuery()
    query.totals = "register"
    query.cursor = "opaque"
    #expect(query.parameters.allSatisfy { $0.name != "force" })
    let date = LedgerDate(rawValue: "2026-02-01")!
    let transaction = TransactionInput(accountId: "account", amountCents: -45, date: date)
    let capture = CaptureConfirmInput(accountId: "account", amountCents: -45, date: date)
    let quick = QuickEntryRequest(text: "coffee", today: date, minorDigits: 2)
    let bodies: [any Encodable] = [
        transaction, capture, quick, TransactionPatch(),
        TagsBody(tagIds: ["tag"]),
        TransferConversionBody(counterpartAccountId: "b", counterpartTransactionId: nil),
        SMSBody(sender: "bank", body: "message", receivedAt: 1, capturedBy: "p1"),
        EmptyBody(), ReparseBody(parseHint: "hint"),
    ]
    for body in bodies {
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(EncodableValue(body))) as! [String: Any]
        #expect(object["force"] == nil)
        // The server refuses reviewedBy: nothing records a verdict any more.
        #expect(object["reviewedBy"] == nil)
    }
}
@Test func sparsePatchDistinguishesOmittedFromClearedFields() throws {
    let untouched = try JSONSerialization.jsonObject(with: JSONEncoder().encode(TransactionPatch())) as! [String: Any]
    #expect(untouched["categoryId"] == nil)
    #expect(untouched["notes"] == nil)
    #expect(untouched["bookingReference"] == nil)
    #expect(untouched["documentReference"] == nil)
    #expect(untouched["rewardPointsUsed"] == nil)
    #expect(untouched["learn"] == nil)
    var patch = TransactionPatch()
    patch.clearCategory = true
    patch.clearNotes = true
    patch.clearBookingReference = true
    patch.clearDocumentReference = true
    patch.clearRewardPointsUsed = true
    patch.learn = false
    let cleared = try JSONSerialization.jsonObject(with: JSONEncoder().encode(patch)) as! [String: Any]
    #expect(cleared["categoryId"] is NSNull)
    #expect(cleared["notes"] is NSNull)
    #expect(cleared["bookingReference"] is NSNull)
    #expect(cleared["documentReference"] is NSNull)
    #expect(cleared["rewardPointsUsed"] is NSNull)
    #expect(cleared["learn"] as? Bool == false)
}

private struct EncodableValue: Encodable {
    let body: any Encodable
    init(_ body: any Encodable) { self.body = body }
    func encode(to encoder: Encoder) throws { try body.encode(to: encoder) }
}
