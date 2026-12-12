import Foundation
import Testing
@testable import WorthnookKit

@Test func amountRolesUseCategoryGroups() throws {
    let url = Bundle.module.resourceURL!.appendingPathComponent("Fixtures/create-transaction.json")
    var envelope = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    var row = try #require(envelope["transaction"] as? [String: Any])
    let categories = [Category(id: "food", groupId: "expense", name: "Food", color: nil, icon: nil, hidden: false, sortOrder: 0),
                      Category(id: "salary", groupId: "income", name: "Salary", color: nil, icon: nil, hidden: false, sortOrder: 0)]
    let groups = [CategoryGroup(id: "expense", name: "Expenses", isIncome: false, sortOrder: 0),
                  CategoryGroup(id: "income", name: "Income", isIncome: true, sortOrder: 1)]
    for (category, amount, transfer, expected) in [
        ("food", 100, false, AmountKind.refund),
        ("food", -100, false, .expense),
        ("salary", 100, false, .income),
        ("missing", 100, false, .neutral),
        ("salary", 100, true, .neutral),
    ] {
        row["categoryId"] = category; row["amountCents"] = amount
        row["transferAccountId"] = transfer ? "bank" : NSNull()
        envelope["transaction"] = row
        let transaction = try JSONDecoder().decode(TransactionEnvelope.self, from: JSONSerialization.data(withJSONObject: envelope)).transaction
        #expect(AmountKind(row: transaction, categories: categories, groups: groups) == expected)
    }
}

@Test func householdDatesRoundTripAcrossTimezones() throws {
    for zone in ["Asia/Kolkata", "America/Los_Angeles", "Pacific/Kiritimati", "UTC"] {
        let calendar = HouseholdCalendar(timezone: zone)
        for text in ["2026-10-02", "2026-03-08", "2026-11-01", "2024-02-29"] {
            let day = try #require(LedgerDate(rawValue: text))
            let midnight = calendar.calendar.startOfDay(for: calendar.date(day))
            #expect(calendar.ledgerDate(midnight) == day)
            #expect(calendar.ledgerDate(calendar.date(day)) == day)
        }
    }
}

@MainActor @Test func cancelledRefreshDoesNotMarkCachedDataStale() async throws {
    let server = StubServer()
    server.route { _ in StubServer.json(#""saved""#) }
    let test = try TestGroup()
    let client = test.client(try await test.signIn(server))
    let cache = ResponseCache(directory: test.store.partition(for: try #require(client.session).generation))
    try await cache.store(JSONEncoder().encode("saved"), path: "value")
    var updates: [LoadState<String>] = []
    await CachedLoader(client: client).load(path: "value", refresh: { throw CancellationError() }) {
        updates.append($0)
    }
    #expect(updates.count == 1)
    guard case .loaded("saved", _, false) = updates.first else {
        Issue.record("Cancellation changed the cached value or its freshness")
        return
    }
}

@Test func aReloadNeverBlanksFiguresOnScreen() {
    let shown = LoadState<String>.loaded("plan", fetchedAt: Date(timeIntervalSince1970: 1), stale: false)
    guard case .loaded("plan", _, false) = shown.replaced(by: .loading) else { Issue.record("Loading blanked the screen"); return }
    guard case .loaded("plan", let at, true) = shown.replaced(by: .failed(.unreachable)), at == Date(timeIntervalSince1970: 1) else {
        Issue.record("An outage did not mark the figures stale"); return
    }
    guard case .failed(.signedOut) = shown.replaced(by: .failed(.signedOut)) else { Issue.record("A sign-out kept figures"); return }
    guard case .loaded("fresh", _, false) = shown.replaced(by: .loaded("fresh", fetchedAt: Date(), stale: false)) else {
        Issue.record("Fresh figures did not replace old ones"); return
    }
    guard case .loading = LoadState<String>.loading.replaced(by: .loading) else { Issue.record("An empty screen should load"); return }
}

@Test func aPlanOnlyUsesFourDigitCalendarYears() {
    #expect(BudgetMonth.adding(1, to: "9999-12") == nil)
    #expect(BudgetMonth.adding(-1, to: "0001-01") == nil)
    #expect(BudgetMonth.adding(1, to: "2025--12") == nil)
    #expect(BudgetMonth.adding(1, to: "2025-12") == "2026-01")
}
