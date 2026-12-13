import Testing
import Foundation
@testable import WorthnookKit

struct CaptureTests {
    let money = MoneyFormatter(currencyCode: "INR", minorDigits: 2)

    @Test func receiptReadInColumnsKeepsTheTotalBesideItsLabel() {
        let trial = ExpenseSuggestion(boxes: [
            ("BLOSSOM CAFE", CGRect(x: 7, y: 88, width: 32, height: 3)),
            ("Latte", CGRect(x: 7, y: 65, width: 13, height: 3)),
            ("TOTAL", CGRect(x: 7, y: 33, width: 14, height: 3)),
            ("150.00", CGRect(x: 76, y: 64, width: 16, height: 3)),
            ("252.00", CGRect(x: 76, y: 32, width: 16, height: 4)),
        ], money: money)
        #expect(trial?.amountCents == 25_200)
        #expect(trial?.payee == "BLOSSOM CAFE")
    }

    @Test func receiptUsesOneLabelledTotal() {
        let text = "Eat Fresh\nGSTIN 12345\nSubtotal 1,000.00\nTax 50\nGRAND TOTAL: ₹1,050.00\nCash 2,000"
        let receipt = ExpenseSuggestion(receipt: text, money: money)
        #expect(receipt?.amountCents == 105_000)
        #expect(receipt?.payee == "Eat Fresh")
        #expect(ExpenseSuggestion(receipt: "Supermarket\nAmount due\nINR 123", money: money)?.amountCents == 12_300)
    }

    @Test(arguments: ["Total 10\nTotal 11", "Change 101.00", "Sub Total 123", "Total -32.90", "Total 12.345", "TOTAL 0", "Total $3.45", "Grand Total Rs 23.4.1"])
    func uncertainReceiptAmountsStayBlank(_ text: String) {
        #expect(ExpenseSuggestion(receipt: text, money: money) == nil)
    }

    @Test func screenshotNeedsAnUnambiguousPayment() {
        let text = "Payment successful\nPaid to Blossom Cafe\n₹252.00\nReference 123456"
        let suggestion = ExpenseSuggestion(receipt: text, money: money)
        #expect(suggestion?.payee == "Blossom Cafe")
        #expect(suggestion?.amountCents == 25_200)
        #expect(ExpenseSuggestion(receipt: text + "\n₹151", money: money) == nil)
        #expect(ExpenseSuggestion(receipt: "₹252.00", money: money) == nil)
        #expect(ExpenseSuggestion(receipt: text + "\nPaid to Another Cafe", money: money) == nil)
        #expect(ExpenseSuggestion(receipt: "Payment failed\nTo Bakery\n₹50", money: money) == nil)
        #expect(ExpenseSuggestion(receipt: "Transaction pending\nAmount paid ₹45", money: money) == nil)
    }

    @Test func screenshotBelongsToOneLoginAndIsConsumedOnce() throws {
        let store = try #require(UserDefaults(suiteName: "test.\(UUID().uuidString)"))
        let login = UUID()
        let receipt = try #require(ExpenseSuggestion(receipt: "Cafe\nTotal ₹252", money: money))
        try QuickLogHandoff.receipt(receipt).deposit(for: login, defaults: store)
        guard case .receipt(let received) = QuickLogHandoff.take(for: login, defaults: store) else {
            Issue.record("Missing receipt")
            return
        }
        #expect(received.amountCents == 25_200)
        #expect(received.payee == "Cafe")
        #expect(QuickLogHandoff.take(for: login, defaults: store) == nil)
        try QuickLogHandoff.voice.deposit(for: login, defaults: store)
        #expect(QuickLogHandoff.take(for: UUID(), defaults: store) == nil)
    }

    @Test func shortPhrasesInEitherOrder() {
        #expect(ExpenseSuggestion(phrase: "Coffee 150", money: money)?.amountCents == 15_000)
        #expect(ExpenseSuggestion(phrase: "₹450.50 at Green Cafe.", money: money)?.payee == "Green Cafe")
        #expect(ExpenseSuggestion(phrase: "Metro 100 and food 250", money: money) == nil)
        #expect(ExpenseSuggestion(phrase: "Shops", money: money) == nil)
        #expect(ExpenseSuggestion(phrase: "December 25, 2026", money: money) == nil)
        #expect(ExpenseSuggestion(phrase: "Lunch -100", money: money) == nil)
        #expect(ExpenseSuggestion(phrase: ".50 at Cafe", money: money) == nil)
    }
}
