import Foundation
import Testing
@testable import WorthnookKit

private func fixture<T: Decodable>(_ name: String, as type: T.Type) throws -> T {
    let url = try #require(Bundle.module.resourceURL).appendingPathComponent("Fixtures/\(name).json")
    return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
}

private let inr = MoneyFormatter(currencyCode: "INR", minorDigits: 2)
private let kolkata = "Asia/Kolkata"

private func bill(_ accountId: String = "card-1", name: String = "HDFC Millennia", due: String,
                  overdue: Bool = false, owed: Int = 3_439_200, short: Int = 0) -> Standing.CardBill {
    let json = """
    {"accountId":"\(accountId)","name":"\(name)","dueDate":"\(due)",
     "owedCents":\(owed),"envelopeAvailableCents":\(owed - short),"shortCents":\(short),
     "state":"\(overdue ? "overdue" : short > 0 ? "short" : "covered")"}
    """
    return try! JSONDecoder().decode(Standing.CardBill.self, from: Data(json.utf8))
}

private let morning = Date(timeIntervalSince1970: 1_792_125_000)

@Test func aReminderFiresAtNineHouseholdTimeThreeDaysBeforeTheDueDate() throws {
    let reminders = CardBillReminders.plan(bills: [bill(due: "2026-10-23")], now: morning, timezone: kolkata, money: inr)
    let reminder = try #require(reminders.first)
    #expect(reminders.count == 1)
    #expect(reminder.identifier == "card-bill-card-1-2026-10-23")
    #expect(reminder.fireAt.year == 2026 && reminder.fireAt.month == 10 && reminder.fireAt.day == 20)
    #expect(reminder.fireAt.hour == 9 && reminder.fireAt.minute == 0)
    #expect(reminder.fireAt.timeZone == TimeZone(identifier: kolkata))
    let fireDate = try #require(reminder.fireAt.calendar?.date(from: reminder.fireAt))
    #expect(fireDate == Date(timeIntervalSince1970: 1_792_467_000))
}

@Test func aReminderSaysCoveredOrShortByTheServersFigure() throws {
    let reminders = CardBillReminders.plan(
        bills: [bill(due: "2026-10-23"), bill("card-2", name: "Axis Credit Card", due: "2026-10-25", owed: 13_472_500, short: 1_357_600)],
        now: morning, timezone: kolkata, money: inr)
    #expect(reminders.map(\.title) == ["HDFC Millennia bill due 23 Oct", "Axis Credit Card bill due 25 Oct"])
    #expect(reminders[0].body == "\(inr.format(3_439_200)) owed. Covered.")
    #expect(reminders[1].body == "\(inr.format(13_472_500)) owed. Short by \(inr.format(1_357_600)).")
}

@Test func overdueBillsAndPassedReminderTimesGetNoReminder() {
    let bills = [
        bill("overdue", due: "2026-10-07", overdue: true),
        bill("today-at-nine-passed", due: "2026-10-19"),
        bill("tomorrow", due: "2026-10-20"),
    ]
    let reminders = CardBillReminders.plan(bills: bills, now: morning, timezone: kolkata, money: inr)
    #expect(reminders.map(\.identifier) == ["card-bill-tomorrow-2026-10-20"])
}

@Test func reschedulingKeepsOneIdentifierPerAccountAndDueDate() {
    let first = CardBillReminders.plan(bills: [bill(due: "2026-10-23", short: 500)], now: morning, timezone: kolkata, money: inr)
    let second = CardBillReminders.plan(bills: [bill(due: "2026-10-23")], now: morning, timezone: kolkata, money: inr)
    #expect(first.map(\.identifier) == second.map(\.identifier))
    #expect(first[0].body != second[0].body)
    #expect(CardBillReminders.stale(pending: first.map(\.identifier), planned: second).isEmpty)
}

@Test func paidMovedOrGoneBillsLoseTheirReminderAndOtherNotificationsStay() {
    let planned = CardBillReminders.plan(bills: [bill(due: "2026-11-20")], now: morning, timezone: kolkata, money: inr)
    let pending = [
        "card-bill-card-1-2026-10-23", // the same card's earlier bill, paid
        "card-bill-card-1-2026-11-20",
        "card-bill-gone-2026-10-25",
        "capture-abc",
    ]
    #expect(CardBillReminders.stale(pending: pending, planned: planned) == ["card-bill-card-1-2026-10-23", "card-bill-gone-2026-10-25"])
}

@Test func theFixtureBillsPlanAReminderForEveryBillNotOverdue() throws {
    let standing = try fixture("standing", as: Standing.self)
    let reminders = CardBillReminders.plan(bills: standing.actions.cardBills, now: morning, timezone: kolkata, money: inr)
    #expect(reminders.map(\.title) == ["HDFC Millennia bill due 23 Oct", "Amex Platinum bill due 28 Oct", "Forex Card bill due 30 Oct"])
    #expect(reminders.last?.body.hasSuffix("Not in the plan.") == true)
}

@Test func readyToAssignWordsFollowTheServersState() {
    #expect(GlanceWording.readyToAssignLabel(.unassigned) == "Ready to Assign")
    #expect(GlanceWording.readyToAssignLabel(.assigned) == "All money assigned")
    #expect(GlanceWording.readyToAssignLabel(.overAssigned) == "Assigned more than you have")
}

@Test func needsYouNamesEachKindTheServerFlags() throws {
    let standing = try fixture("standing", as: Standing.self)
    #expect(GlanceWording.needsYou(standing.actions) == "1 bill overdue, 1 bill short")
    let json = """
    {"overspent":{"cents":1500,"categories":[{"categoryId":"a","name":"Dining Out","availableCents":-1500}]},
     "underfunded":{"count":0,"cents":0},"cardBills":[],"bankMessages":{"count":0}}
    """
    let actions = try JSONDecoder().decode(Standing.Actions.self, from: Data(json.utf8))
    #expect(GlanceWording.needsYou(actions) == "1 overspent")
    let messages = try JSONDecoder().decode(Standing.Actions.self, from: Data("""
    {"overspent":{"cents":0,"categories":[]},"underfunded":{"count":0,"cents":0},"cardBills":[],"bankMessages":{"count":2}}
    """.utf8))
    #expect(GlanceWording.needsYouLines(messages) == ["2 messages to add"])
}

@Test func categoryLeftReadsAvailableOnly() throws {
    let plan = try fixture("budget-plan", as: BudgetPlan.self)
    let wording = GlanceWording(money: inr)
    let dining = try #require(plan.groups.flatMap(\.categories).first { $0.categoryName == "Dining Out" })
    let groceries = try #require(plan.groups.flatMap(\.categories).first { $0.categoryName == "Groceries" })
    let investments = try #require(plan.groups.flatMap(\.categories).first { $0.categoryName == "Investments" })
    #expect(wording.left(dining) == "\(inr.format(2_272_600)) left")
    #expect(wording.left(dining, compact: true) == "\(inr.formatCompact(2_272_600)) left")
    #expect(wording.left(groceries) == "\(inr.format(100_000)) over")
    #expect(wording.leftSentence(dining) == "Dining Out has \(inr.format(2_272_600)) left this month.")
    #expect(wording.leftSentence(groceries) == "Groceries is \(inr.format(100_000)) over this month.")
    #expect(wording.leftSentence(investments) == "Investments has nothing left this month.")
    #expect(GlanceWording.notInPlan("Old Category") == "Old Category is not in this month's plan.")
}

@Test func cardOnlyOverspendingIsSpokenAsCardDebt() throws {
    let json = """
    {"categoryId":"c","categoryName":"Fuel","assignedCents":0,"activityCents":-4000,"availableCents":-4000,
     "spendingCents":4000,"monthLeftCents":0,"upcomingCents":0,"isCreditCardPayment":false,
     "cashOverspentCents":0,"creditOverspentCents":4000,"target":null,"targetProgress":null,"status":"overspent_card",
     "spend":{"budgetCents":0,"percent":null,"state":"over"}}
    """
    let fuel = try JSONDecoder().decode(BudgetCategoryPlan.self, from: Data(json.utf8))
    #expect(GlanceWording(money: inr).leftSentence(fuel) == "Fuel is \(inr.format(4_000)) over this month, on a card.")
}

@Test func categoryEntitiesCarryThePlansNamesAndGroups() throws {
    let plan = try fixture("budget-plan", as: BudgetPlan.self)
    let entities = CategoryEntity.all(in: plan)
    #expect(entities.count == plan.groups.flatMap(\.categories).count)
    let dining = try #require(entities.first { $0.name == "Dining Out" })
    #expect(dining.id == "8b39839e-f352-5ce9-bcb2-319a5471c169")
    #expect(dining.groupName == "Lifestyle")
}

@Test func staleLabelNamesTheFetchTime() {
    let label = GlanceWording.staleLabel(morning)
    #expect(label.hasPrefix("From "))
    #expect(label.hasSuffix(" · server unreachable"))
}
