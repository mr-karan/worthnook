import Foundation
import Testing
@testable import WorthnookKit

/// Runs only from ios/scripts/run-session-integration.sh, against a seeded server with the dev login.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["WORTHNOOK_SESSION_TEST_URL"] != nil))
struct SessionServerIntegrationTests {
    let server = ServerOrigin(ProcessInfo.processInfo.environment["WORTHNOOK_SESSION_TEST_URL"] ?? "http://127.0.0.1", allowsHTTP: true)!

    @Test func bearerSessionReadsWritesAndSignsOutOnTheRealServer() async throws {
        let test = try TestGroup(transport: .worthnook)
        let status = try await test.store.status(server: server)
        #expect(!status.setupRequired)
        await #expect(throws: SignInError.wrongCredentials) {
            try await test.store.signIn(server: server, username: "dev", password: "not the password")
        }
        let session = try await test.store.signIn(server: server, username: "dev", password: "worthnook-dev")
        let client = test.client(session)
        let launch = try await client.bootstrap()
        #expect(launch.owner?.username == "dev")
        #expect(!launch.accounts.isEmpty)
        #expect(launch.budget.month == launch.month)

        let account = try #require(launch.accounts.first { $0.kind != .creditCard })
        let flow = try await client.cashFlow()
        #expect(flow.today == launch.today)
        #expect(flow.through > flow.today)
        let check = try await client.accountReview(account.id)
        try await client.reconcile(check, statementBalanceCents: check.clearedBalanceCents, transactionIds: [])
        let salary = try await client.createBill(BillDraft(name: "Deposit", accountId: account.id, amountCents: 2_500, nextDueDate: launch.today))
        var deposit = BillDraft(salary)
        deposit.name = "Payday deposit"
        let revised = try await client.updateBill(salary.id, deposit)
        #expect(revised.amountCents == 2_500)
        let projected = try await client.cashFlow()
        let event = try #require(projected.events.first { $0.kind == "income" && $0.id == salary.id })
        #expect(event.projectedBalanceCents - event.withoutIncomeCents == 2_500)
        #expect(Set(projected.events.map(\.occurrence)).count == projected.events.count)
        try await client.deleteBill(salary.id)
        let payday = try await client.preview(month: launch.month, scenario: .payday)
        #expect(payday.readyBeforeCents == launch.budget.readyToAssign)
        let category = try #require(launch.budget.groups.flatMap(\.categories).first { !$0.isCreditCardPayment })
        let purchase = PlanScenario.purchase(categoryId: category.id, amountCents: 3_400, source: .suggested)
        let result = try await client.preview(month: launch.month, scenario: purchase)
        #expect(result.changes.contains { $0.categoryId == category.id })
        #expect(try await client.budgetPlan(month: launch.month) == launch.budget)
        let cover = PlanScenario.cover(categoryId: category.id, amountCents: 100, source: .ready)
        let reviewed = try await client.preview(month: launch.month, scenario: cover)
        try #require(reviewed.canApply)
        let next = try await client.apply(cover, reviewed: reviewed)
        #expect(next.category(category.id)?.assignedCents == category.assignedCents + 100)
        await #expect(throws: APIError.self) { try await client.apply(cover, reviewed: reviewed) }
        let created = try await client.createTransaction(TransactionInput(accountId: account.id, amountCents: -1_234, date: launch.today, payeeName: "Kit integration"))
        let current = try await client.accountReview(account.id)
        let entry = try #require(current.entries.first { $0.id == created.id })
        let posted = current.clearedBalanceCents + (entry.cleared ? -entry.amountCents : entry.amountCents)
        await #expect(throws: APIError.self) {
            try await client.reconcile(current, statementBalanceCents: posted + 1, transactionIds: [entry.id])
        }
        try await client.reconcile(current, statementBalanceCents: posted, transactionIds: [entry.id])
        #expect(try await client.accountReview(account.id).clearedBalanceCents == posted)
        var patch = TransactionPatch()
        patch.notes = .set("from swift test")
        #expect(try await client.updateTransaction(created.id, patch).notes == "from swift test")
        var query = SearchQuery()
        query.query = "Kit integration"
        #expect(try await client.search(query).transactions.map(\.id) == [created.id])
        let variable = try await client.createBill(BillDraft(name: "Kit integration", accountId: account.id,
                                                             amountCents: -1_200, nextDueDate: launch.today))
        let bills = try await client.bootstrap().bills
        let due = try #require(bills.dueSoon.first { $0.bill.id == variable.id })
        #expect(due.paymentOptions?.map(\.id) == [created.id])
        #expect(due.paymentOptions?.first?.amountCents == -1_234)
        for _ in 0..<2 {
            let linked = try await client.linkBillPayment(variable.id, dueDate: due.dueDate, transactionId: created.id)
            #expect(linked.transaction.id == created.id)
        }
        let after = try await client.bootstrap().bills
        #expect(after.paidThisMonth.filter { $0.bill.id == variable.id }.map(\.paidAmountCents) == [1_234])
        #expect(try await client.search(query).transactions.map(\.id) == [created.id])
        try await client.deleteBill(variable.id)
        try await client.deleteTransaction(created.id)

        let bill = try await client.createBill(BillDraft(name: "Kit bill", accountId: account.id, amountCents: -500, nextDueDate: launch.today))
        let key = UUID()
        let first = try await client.markBillPaid(bill.id, dueDate: bill.nextDueDate, retryKey: key)
        let retry = try await client.markBillPaid(bill.id, dueDate: bill.nextDueDate, retryKey: key)
        #expect(first.transaction.id == retry.transaction.id, "A resent retry key books one payment")
        try await client.deleteTransaction(first.transaction.id)
        try await client.deleteBill(bill.id)

        #expect(try await test.store.signOut(session) == .revoked)
        await #expect(throws: APIError.signedOut) { try await client.bootstrap() }
    }
}
