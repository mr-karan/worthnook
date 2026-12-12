import Foundation
import Testing
@testable import WorthnookKit

// Fixtures come from ios/scripts/generate-fixtures.mjs, which drives a real server through its API.

@Test func bootstrapDecodesEveryLaunchFigure() throws {
    let launch: Bootstrap = try decodeFixture("bootstrap")
    #expect(launch.settings == LedgerSettings(currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "Asia/Kolkata", aiEnabled: false))
    #expect(!launch.aiEnabled)
    #expect(launch.owner == Owner(id: "owner", username: "asha", name: "Asha"))
    #expect(launch.month == launch.budget.month)
    #expect(launch.period == launch.budget.period)
    #expect(launch.accounts.map(\.name) == ["HDFC Savings", "HDFC Millennia", "Wallet"])
    let card = try #require(launch.accounts.first { $0.kind == .creditCard })
    #expect(card.last4 == "7730")
    #expect(card.statementDay == 5 && card.paymentDueDay == 23)
    #expect(card.balanceCents == card.clearedBalanceCents + card.unclearedBalanceCents)
    #expect(launch.categoryGroups.contains { $0.isIncome })
    #expect(launch.categories.map(\.name).contains("Groceries"))
    #expect(launch.recentTransactions.contains { $0.isTransfer })
    #expect(launch.money.format(64_900) == "₹649.00")
}

@Test func bootstrapBillsMatchTheSummaryRoute() throws {
    let launch: Bootstrap = try decodeFixture("bootstrap")
    let summary: BillsSummary = try decodeFixture("bills-summary")
    #expect(launch.bills == summary)
    #expect(summary.dueSoon.map(\.bill.name) == ["Netflix"])
    #expect(summary.dueSoon.first?.status == .dueSoon)
    #expect(summary.dueSoon.first?.covered == true)
    #expect(summary.upcoming.map(\.bill.name) == ["Rent"])
    #expect(summary.paidThisMonth.map(\.bill.name) == ["Gym"])
    #expect(summary.paidThisMonth.first?.matchedBy == .linked)
    let totals = summary.totals
    #expect(totals.committedCents == totals.paidCents + totals.unpaidCents)
    #expect(totals.unpaidCents == totals.overdueCents + totals.dueSoonCents + totals.upcomingCents)
    #expect(summary.reminders.map(\.title) == ["Netflix", "Rent"])
    #expect(summary.reminders.allSatisfy { $0.remindDate <= $0.dueDate })
}

@Test func writeResponsesDecode() throws {
    let account: [String: Account] = try decodeFixture("account")
    #expect(account["account"]?.kind == .savings)
    let bill: [String: Bill] = try decodeFixture("bill")
    #expect(bill["bill"]?.amountCents == -64_900)
    #expect(bill["bill"]?.cadence == .monthly)
    let paid: MarkPaidResult = try decodeFixture("mark-paid")
    #expect(paid.transaction.recurrenceId == paid.bill.id)
    #expect(paid.transaction.origin == .recurrence)
    #expect(paid.bill.nextDueDate > paid.transaction.date, "Mark paid steps the due date")
    let created: TransactionEnvelope = try decodeFixture("create-transaction")
    #expect(created.transaction.payeeName == "Swiggy")
    let page: SearchPage = try decodeFixture("search")
    #expect(!page.transactions.isEmpty)
    #expect(page.nextCursor == nil)
    let settings: LedgerSettings = try decodeFixture("settings")
    #expect(settings.aiEnabled == nil)
}

@Test func authFixturesDecode() throws {
    let empty: AuthStatus = try decodeFixture("auth-status-setup")
    #expect(empty.setupRequired && !empty.loggedIn && empty.owner == nil)
    let status: AuthStatus = try decodeFixture("auth-status")
    #expect(!status.setupRequired && status.loggedIn)
    #expect(status.owner == AuthStatus.Who(username: "asha", name: "Asha"))
    let issued: IssuedToken = try decodeFixture("auth-setup")
    #expect(issued.user.username == "asha")
}
