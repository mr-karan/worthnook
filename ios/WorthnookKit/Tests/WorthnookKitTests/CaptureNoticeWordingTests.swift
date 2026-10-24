import Foundation
import Testing
@testable import WorthnookKit

private func capture(draft: String?) throws -> Capture {
    let draftJSON = draft ?? "null"
    let json = """
    {"id":"c1","sender":"+919800000000","body":"Spent INR 3500 on groceries","receivedAt":1,"capturedBy":null,
     "sourceRef":"r","status":"unreadable","parseHint":null,"draft":\(draftJSON),"parseError":"No matching account",
     "transactionId":null,"createdAt":1,"updatedAt":1}
    """
    return try JSONDecoder().decode(Capture.self, from: Data(json.utf8))
}

private let rupees = CaptureNoticeWording(money: MoneyFormatter(currencyCode: "INR", minorDigits: 2))
private let noAccountDraft = """
{"amountCents":350000,"isIncome":false,"accountId":null,"categoryId":"g","categoryHint":"Groceries","date":"2026-10-24"}
"""

@Test func parsedMessageWithoutAccountAsksWhichAccountPaid() throws {
    let message = try capture(draft: noAccountDraft)
    #expect(CaptureNoticeWording.needsAccount(message))
    #expect(rupees.line(for: message) == "₹3,500.00 · Groceries: which account paid?")
    let notice = rupees.notification(for: message)
    #expect(notice.title == "₹3,500.00 · Groceries: which account paid?")
    #expect(notice.body == "Tap to add.")
}

@Test func messageWithoutDraftStillCouldNotBeRead() throws {
    let message = try capture(draft: nil)
    #expect(!CaptureNoticeWording.needsAccount(message))
    #expect(rupees.line(for: message) == "1 bank message could not be read")
    #expect(rupees.notification(for: message).body == "+919800000000")
}

@Test func missingHouseholdCurrencyDropsOnlyTheAmount() throws {
    let message = try capture(draft: noAccountDraft)
    #expect(CaptureNoticeWording(money: nil).line(for: message) == "Groceries: which account paid?")
}

@Test func activitySummaryNamesWhatTheMessagesNeed() throws {
    let needsAccount = try capture(draft: noAccountDraft)
    let unread = try capture(draft: nil)
    #expect(rupees.summary([needsAccount], more: false) == "₹3,500.00 · Groceries: which account paid?")
    #expect(rupees.summary([needsAccount, needsAccount], more: false) == "2 bank messages need an account")
    #expect(rupees.summary([unread, unread], more: true) == "2+ bank messages could not be read")
    #expect(rupees.summary([needsAccount, unread], more: false) == "2 bank messages to add")
}
