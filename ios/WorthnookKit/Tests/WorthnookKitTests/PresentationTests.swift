import Foundation
import Testing
@testable import WorthnookKit

@Test func amountRolesUseCategoryGroups() throws {
    let url = Bundle.module.resourceURL!.appendingPathComponent("Fixtures/transaction.json")
    var envelope = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    var row = try #require(envelope["transaction"] as? [String: Any])
    let categories = [Category(id: "food", name: "Food", groupId: "expense", hidden: false),
                      Category(id: "salary", name: "Salary", groupId: "income", hidden: false)]
    let groups = [CategoryGroup(id: "expense", name: "Expenses", isIncome: false, sortOrder: 0),
                  CategoryGroup(id: "income", name: "Income", isIncome: true, sortOrder: 1)]
    for (category, amount, transfer, origin, expected) in [
        ("food", 100, false, "manual", AmountKind.refund),
        ("food", -100, false, "manual", .expense),
        ("salary", 100, false, "manual", .income),
        ("missing", 100, false, "manual", .neutral),
        ("salary", 100, true, "transfer", .neutral),
        ("food", 100, false, "reconcile", .neutral)
    ] {
        row["categoryId"] = category; row["amountCents"] = amount
        row["transferAccountId"] = transfer ? "bank" : NSNull()
        row["origin"] = origin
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

@Test func householdPreferencesBelongToOneSignIn() throws {
    let users = Users(users: [User(id: "person", name: "Person", username: "person")],
                      currencyCode: "JPY", minorDigits: 0, timezone: "Asia/Tokyo", aiEnabled: false, voiceEnabled: true)
    let session = Session(generation: UUID(), server: ServerOrigin("https://money.example.org")!, user: users.users[0])
    let saved = try JSONEncoder().encode(HouseholdPreferences(session: session, household: users))
    let restored = try JSONDecoder().decode(HouseholdPreferences.self, from: saved)
    #expect(restored.generation == session.generation)
    let household = restored.household(for: session)
    #expect(household.users.map(\.id) == ["person"])
    #expect(household.currencyCode == "JPY")
    #expect(household.minorDigits == 0)
    #expect(household.timezone == "Asia/Tokyo")
    #expect(household.voiceEnabled == true)
}

@Test func preferencesSavedBeforeSignInAreNotRead() {
    let legacy = Data(#"{"userID":"opaque-user-id","currencyCode":"INR","minorDigits":2,"timezone":"Asia/Kolkata","aiEnabled":false}"#.utf8)
    #expect(throws: DecodingError.self) { try JSONDecoder().decode(HouseholdPreferences.self, from: legacy) }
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
