import Foundation
import Testing
@testable import WorthnookKit

private struct AccountsFixture: Decodable { let accounts: [Account] }
private struct CategoriesFixture: Decodable { let categories: [WorthnookKit.Category] }
private struct GroupsFixture: Decodable { let groups: [CategoryGroup] }
private struct PayeesFixture: Decodable { let payees: [Payee] }
private struct TagsFixture: Decodable { let tags: [WorthnookKit.Tag] }

@Test func usersFixtureCarriesIdNameAndUsername() throws {
    let data = try Data(contentsOf: Bundle.module.resourceURL!.appendingPathComponent("Fixtures/users.json"))
    let household = try JSONDecoder().decode(Users.self, from: data)
    #expect(household.users.count == 2)
    #expect(household.users.allSatisfy { !$0.id.isEmpty })
    #expect(household.users.map(\.name) == ["Dev", "Dev 2"])
    #expect(household.users.map(\.username) == ["dev", "dev2"])
    #expect(household.aiEnabled == false)
}

@Test func currentUserNamesTheKeyOwner() throws {
    let data = Data(#"{"user":{"id":"p2","name":"Person 2","username":"person2"}}"#.utf8)
    let owner = try JSONDecoder().decode(CurrentUser.self, from: data).user
    #expect(owner.id == "p2")
    #expect(owner.name == "Person 2")
    #expect(owner.username == "person2")
}

@Test func accountsFixtureCarriesCurrencyAndPlanBalance() throws {
    let data = try Data(contentsOf: Bundle.module.resourceURL!.appendingPathComponent("Fixtures/accounts.json"))
    let accounts = try JSONDecoder().decode(AccountsFixture.self, from: data).accounts
    #expect(accounts.allSatisfy { $0.currencyCode != nil && $0.balancePlanCents != nil })
    #expect(accounts.first?.currencyCode == "INR")
    #expect(accounts.first?.balancePlanCents == 49_392_000)
}

@Test(arguments: [
    "health", "users", "accounts", "categories", "category-groups", "payees", "tags", "search", "transaction", "transaction-card-payment", "delete-transaction",
    "patch-transaction", "put-tags", "create-transaction", "convert-to-transfer", "overview", "period-report", "history", "ingest-sms", "captures", "capture",
    "reparse-capture", "confirm-capture", "dismiss-capture", "quick-entry-unavailable", "error-validation",
    "error-not-found", "error-unauthorized", "error-source-identity-conflict", "error-projection-invalid", "error-rate-limited", "error-card-counterpart-candidates",
]) func seededEndpointFixtureDecodes(_ name: String) throws {
    let directory = Bundle.module.resourceURL!.appendingPathComponent("Fixtures")
    let data = try Data(contentsOf: directory.appendingPathComponent("\(name).json"))
    let type: any Decodable.Type
    switch name {
    case "health": type = Health.self
    case "users": type = Users.self
    case "accounts": type = AccountsFixture.self
    case "categories": type = CategoriesFixture.self
    case "category-groups": type = GroupsFixture.self
    case "payees": type = PayeesFixture.self
    case "tags": type = TagsFixture.self
    case "search": type = SearchPage.self
    case "delete-transaction": type = DeletedTransaction.self
    case "transaction", "transaction-card-payment", "patch-transaction", "put-tags", "create-transaction": type = TransactionEnvelope.self
    case "convert-to-transfer": type = CardConversion.self
    case "overview": type = Overview.self
    case "period-report": type = PeriodReport.self
    case "history": type = [HistoryMonth].self
    case "ingest-sms", "reparse-capture": type = IngestCapture.self
    case "captures": type = CapturePage.self
    case "capture": type = CaptureEnvelope.self
    case "confirm-capture": type = CaptureConfirmation.self
    case "dismiss-capture": type = CaptureDelete.self
    case "quick-entry-unavailable", "error-validation", "error-not-found", "error-unauthorized", "error-source-identity-conflict", "error-projection-invalid", "error-rate-limited", "error-card-counterpart-candidates": type = ErrorFixture.self
    default: throw FixtureError.unknown(name)
    }
    _ = try JSONDecoder().decode(type, from: data)
}
private enum FixtureError: Error { case unknown(String) }
private struct ErrorFixture: Decodable { let error: String; let code: String }

@Test func realErrorEnvelopesMapToTypedFailures() throws {
    let directory = Bundle.module.resourceURL!.appendingPathComponent("Fixtures")
    func mapped(_ name: String, status: Int) throws -> APIError {
        APIError.map(status: status, data: try Data(contentsOf: directory.appendingPathComponent("\(name).json")))
    }
    guard case .validation(let issues) = try mapped("error-validation", status: 400) else { Issue.record("Validation envelope not mapped"); return }
    #expect(issues.contains { $0.path == "accountId" })
    guard case .conflict(let existing) = try mapped("error-source-identity-conflict", status: 409) else { Issue.record("Source identity not mapped"); return }
    #expect(existing != nil)
    guard case .conflictCandidates(let candidates) = try mapped("error-card-counterpart-candidates", status: 409) else { Issue.record("Counterpart ambiguity not mapped"); return }
    #expect(candidates.count == 2)
    guard case .notFound = try mapped("error-not-found", status: 404) else { Issue.record("Not found not mapped"); return }
    guard case .signedOut = try mapped("error-unauthorized", status: 401) else { Issue.record("Unauthorized not mapped"); return }
    guard case .aiUnavailable = try mapped("quick-entry-unavailable", status: 503) else { Issue.record("AI unavailable not mapped"); return }
    guard case .projectionInvalid(let rule) = try mapped("error-projection-invalid", status: 422) else { Issue.record("Projection failure not mapped"); return }
    #expect(rule?.contains("no-such-category") == true)
    let rateData = try Data(contentsOf: directory.appendingPathComponent("error-rate-limited.json"))
    let header = try JSONDecoder().decode(RateFixture.self, from: rateData).retryAfter
    guard case .rateLimited(let seconds) = APIError.map(status: 429, data: rateData, retryAfter: header) else { Issue.record("Rate limit not mapped"); return }
    #expect(seconds == 60)
}
private struct RateFixture: Decodable { let retryAfter: String }

@Test func onlyACardPaymentLookingRowCarriesAHint() throws {
    let directory = Bundle.module.resourceURL!.appendingPathComponent("Fixtures")
    let plain = try JSONDecoder().decode(TransactionEnvelope.self, from: Data(contentsOf: directory.appendingPathComponent("transaction.json")))
    #expect(plain.cardPayment == nil)
    let hinted = try JSONDecoder().decode(TransactionEnvelope.self, from: Data(contentsOf: directory.appendingPathComponent("transaction-card-payment.json")))
    let hint = try #require(hinted.cardPayment)
    #expect(hint.signal.side == "bank_debit")
    #expect(hint.suggestedCounterpartAccountId != nil)
}

@Test func couldNotReadListHoldsUnbookedMessagesWithTheirReason() throws {
    let data = try Data(contentsOf: Bundle.module.resourceURL!.appendingPathComponent("Fixtures/captures.json"))
    let page = try JSONDecoder().decode(CapturePage.self, from: data)
    #expect(page.captures.allSatisfy { $0.status == .pending || $0.status == .unreadable })
    let unreadable = try #require(page.captures.first { $0.status == .unreadable && $0.draft != nil })
    #expect(unreadable.parseError == "No matching account")
    #expect(unreadable.draft?.amountCents == 64_000)
    #expect(unreadable.draft?.accountId == nil)
}

@Test func ingestReportsWhetherTheServerBookedTheMessage() throws {
    let directory = Bundle.module.resourceURL!.appendingPathComponent("Fixtures")
    let ingested = try JSONDecoder().decode(IngestCapture.self, from: Data(contentsOf: directory.appendingPathComponent("ingest-sms.json")))
    #expect(ingested.capture?.status.couldNotBook == true)
    let confirmed = try JSONDecoder().decode(CaptureConfirmation.self, from: Data(contentsOf: directory.appendingPathComponent("confirm-capture.json")))
    #expect(confirmed.capture.status == .confirmed)
    #expect(confirmed.capture.transactionId == confirmed.transaction.id)
    #expect(confirmed.transaction.origin == .sms)
}

@Test func parsedDraftConfidenceLevelsDecodeWithoutPercentPresentation() throws {
    let capture = try JSONDecoder().decode(CaptureDraft.self, from: Data(#"{"amountCents":1234,"confidence":0.31,"confidenceLevel":"low"}"#.utf8))
    #expect(capture.confidenceLevel == .low)
    let quick = try JSONDecoder().decode(QuickEntryDraft.self, from: Data(#"{"amountCents":45000,"isIncome":false,"confidence":0.8,"confidenceLevel":"high"}"#.utf8))
    #expect(quick.confidenceLevel == .high)
}

@Test func overviewSeparatesFullMonthEndFromCountedThroughDate() throws {
    let data = try Data(contentsOf: Bundle.module.resourceURL!.appendingPathComponent("Fixtures/overview.json"))
    let overview = try JSONDecoder().decode(Overview.self, from: data)
    #expect(overview.period.startDate.rawValue == "2026-02-01")
    #expect(overview.period.endDate.rawValue == "2026-02-15")
    #expect(overview.period.cycleEnd?.rawValue == "2026-02-28")
    #expect(overview.period.salaryDay == 1)
}

@Test func oldCachedOverviewPeriodDecodesWithoutInventingMonthDates() throws {
    let data = Data(#"{"startDate":"2026-08-26","endDate":"2026-09-05","kind":"month"}"#.utf8)
    let period = try JSONDecoder().decode(OverviewPeriod.self, from: data)
    #expect(period.cycleEnd == nil)
    #expect(period.salaryDay == nil)
    #expect(period.endDate.rawValue == "2026-09-05")
}
