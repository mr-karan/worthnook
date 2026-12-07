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
        let created = try await client.createTransaction(TransactionInput(accountId: account.id, amountCents: -1_234, date: launch.today, payeeName: "Kit integration"))
        var patch = TransactionPatch()
        patch.notes = .set("from swift test")
        #expect(try await client.updateTransaction(created.id, patch).notes == "from swift test")
        var query = SearchQuery()
        query.query = "Kit integration"
        #expect(try await client.search(query).transactions.map(\.id) == [created.id])
        try await client.deleteTransaction(created.id)

        let bill = try await client.createBill(BillDraft(name: "Kit bill", accountId: account.id, amountCents: -500, nextDueDate: launch.today))
        let key = UUID()
        let first = try await client.markBillPaid(bill.id, retryKey: key)
        let retry = try await client.markBillPaid(bill.id, retryKey: key)
        #expect(first.transaction.id == retry.transaction.id, "A resent retry key books one payment")
        try await client.deleteTransaction(first.transaction.id)
        try await client.deleteBill(bill.id)

        #expect(try await test.store.signOut(session) == .revoked)
        await #expect(throws: APIError.signedOut) { try await client.bootstrap() }
    }
}
