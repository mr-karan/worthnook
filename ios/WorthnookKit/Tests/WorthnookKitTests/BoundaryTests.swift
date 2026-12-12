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

@Test func cacheInvalidatesEverythingAfterAWrite() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let cache = ResponseCache(directory: directory)
    try await cache.store(Data("row".utf8), path: "transactions/search")
    try await cache.store(Data("launch".utf8), path: "bootstrap")
    try await cache.invalidateAll()
    #expect(try await cache.load(path: "transactions/search") == nil)
    #expect(try await cache.load(path: "bootstrap") == nil)
    try await cache.store(Data("again".utf8), path: "bootstrap")
    #expect(try await cache.load(path: "bootstrap")?.body == Data("again".utf8))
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
    query.accountIds = ["a1", "a2"]
    query.categoryIds = ["food"]
    query.uncategorised = true
    query.query = ""
    #expect(query.parameters.filter { $0.name == "accountId" }.map(\.value) == ["a1", "a2"])
    #expect(query.parameters.filter { $0.name == "categoryId" }.map(\.value) == ["food"])
    #expect(query.parameters.contains(URLQueryItem(name: "uncategorised", value: "true")))
    #expect(!query.parameters.contains { $0.name == "query" }, "An empty search box sends no query")
}

/// The server parses every body strictly: a key it does not know is a 400, and `force` must never travel.
@Test func commandBodiesCarryOnlyKeysTheServerAccepts() throws {
    let date = LedgerDate(rawValue: "2026-12-06")!
    let cases: [(any Encodable, Set<String>)] = [
        (TransactionInput(accountId: "a", amountCents: -45, date: date), ["accountId", "amountCents", "date"]),
        (TransactionInput(accountId: "a", amountCents: -45, date: date, transferAccountId: "b"), ["accountId", "amountCents", "date", "transferAccountId"]),
        (TransactionPatch(), []),
        (QuickEntryBody(text: "450 swiggy", today: nil), ["text"]),
        (MarkPaidBody(id: "retry", dueDate: date, date: nil), ["id", "dueDate"]),
        (SettingsPatch(salaryDay: 25), ["salaryDay"]),
        (CategoryPatch(hidden: true), ["hidden"]),
        (AccountDraft(name: "Cash", kind: .cash), ["name", "kind", "last4", "openingBalanceCents", "statementDay", "paymentDueDay", "archived"]),
        (BillDraft(name: "Rent", accountId: "a", amountCents: -100, nextDueDate: date),
         ["name", "payeeName", "accountId", "categoryId", "amountCents", "cadence", "nextDueDate", "autopay", "remindDaysBefore", "active", "notes"]),
    ]
    for (body, keys) in cases {
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(EncodableValue(body))) as! [String: Any]
        #expect(Set(object.keys) == keys, "\(type(of: body))")
        #expect(object["force"] == nil)
    }
}

@Test func sparsePatchDistinguishesOmittedFromClearedFields() throws {
    var patch = TransactionPatch()
    patch.categoryId = .clear
    patch.notes = .set("Dinner")
    let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(patch)) as! [String: Any]
    #expect(object["categoryId"] is NSNull)
    #expect(object["notes"] as? String == "Dinner")
    #expect(object["payeeName"] == nil)
    #expect(Edit<String>(nil).isClear)
}

@Test func accountDraftDropsCardDaysFromOtherKinds() throws {
    let bank = AccountDraft(name: "Bank", kind: .savings, statementDay: 5, paymentDueDay: 23)
    let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(bank)) as! [String: Any]
    #expect(object["statementDay"] is NSNull)
    #expect(object["last4"] is NSNull)
    let card = AccountDraft(name: "Card", kind: .creditCard, last4: "7730", statementDay: 5, paymentDueDay: 23)
    let cardObject = try JSONSerialization.jsonObject(with: JSONEncoder().encode(card)) as! [String: Any]
    #expect(cardObject["paymentDueDay"] as? Int == 23)
    #expect(cardObject["kind"] as? String == "credit_card")
}

private extension Edit {
    var isClear: Bool { if case .clear = self { true } else { false } }
}

private struct EncodableValue: Encodable {
    let body: any Encodable
    init(_ body: any Encodable) { self.body = body }
    func encode(to encoder: Encoder) throws { try body.encode(to: encoder) }
}
