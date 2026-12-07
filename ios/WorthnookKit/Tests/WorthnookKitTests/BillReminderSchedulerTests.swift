import Foundation
import Testing
@testable import WorthnookKit

private let inr = MoneyFormatter(currencyCode: "INR", minorDigits: 2)

private func reminder(_ id: String, kind: BillReminder.Kind = .bill, title: String, due: String, remind: String,
                      amount: Int = 64_900, covered: Bool = true, short: Int = 0) -> BillReminder {
    BillReminder(id: id, kind: kind, sourceId: id, title: title, dueDate: LedgerDate(rawValue: due)!,
                 remindDate: LedgerDate(rawValue: remind)!, amountCents: amount, covered: covered, shortCents: short, categoryName: nil)
}

/// A household instant: `hour` o'clock on `day` in Asia/Kolkata.
private func kolkata(_ day: String, hour: Int) -> Date {
    let calendar = HouseholdCalendar(timezone: "Asia/Kolkata")
    let noon = calendar.date(LedgerDate(rawValue: day)!)
    return calendar.calendar.date(bySettingHour: hour, minute: 0, second: 0, of: noon)!
}

actor FakeCenter: ReminderCenter {
    var pending: [String: PlannedReminder] = [:]
    var delivered: [String] = []
    init(pending: [String] = [], delivered: [String] = []) {
        for id in pending { self.pending[id] = PlannedReminder(identifier: id, fireAt: DateComponents(), title: "", body: "") }
        self.delivered = delivered
    }
    func pendingIdentifiers() -> [String] { Array(pending.keys).sorted() }
    func deliveredIdentifiers() -> [String] { delivered }
    func removePending(_ identifiers: [String]) { for id in identifiers { pending.removeValue(forKey: id) } }
    func removeDelivered(_ identifiers: [String]) { delivered.removeAll { identifiers.contains($0) } }
    func schedule(_ reminder: PlannedReminder) { pending[reminder.identifier] = reminder }
}

@Test func remindersFireAtNineHouseholdTimeOnTheServersRemindDate() throws {
    let launch: Bootstrap = try decodeFixture("bootstrap")
    let planned = BillReminderScheduler.plan(launch.bills.reminders, now: kolkata("2026-12-06", hour: 10), timezone: "Asia/Kolkata", money: inr)
    #expect(planned.map(\.identifier) == launch.bills.reminders.map { "bill-reminder-\($0.id)" })
    let netflix = try #require(planned.first)
    #expect(netflix.fireAt.year == 2026 && netflix.fireAt.month == 12 && netflix.fireAt.day == 7)
    #expect(netflix.fireAt.hour == 9 && netflix.fireAt.minute == 0)
    #expect(netflix.fireAt.timeZone?.identifier == "Asia/Kolkata")
    #expect(netflix.title == "Netflix due 9 Dec")
    #expect(netflix.body == "₹649.00. Covered by the plan.")
}

@Test func cardRemindersAndShortfallsAreWorded() {
    let card = reminder("card:hdfc:2026-12-23", kind: .card, title: "HDFC Millennia payment", due: "2026-12-23", remind: "2026-12-20",
                        amount: 1_200_000, covered: false, short: 200_000)
    let planned = BillReminderScheduler.plan([card], now: kolkata("2026-12-06", hour: 10), timezone: "Asia/Kolkata", money: inr)
    #expect(planned.first?.title == "HDFC Millennia payment due 23 Dec")
    #expect(planned.first?.body == "₹12,000.00. Short by ₹2,000.00.")
}

@Test func aReminderWhoseTimeHasPassedIsSkipped() {
    let today = reminder("bill:a:2026-12-08", title: "Gym", due: "2026-12-08", remind: "2026-12-06")
    let before = BillReminderScheduler.plan([today], now: kolkata("2026-12-06", hour: 8), timezone: "Asia/Kolkata", money: inr)
    let after = BillReminderScheduler.plan([today], now: kolkata("2026-12-06", hour: 10), timezone: "Asia/Kolkata", money: inr)
    #expect(before.count == 1)
    #expect(after.isEmpty)
}

@Test func rescheduleRemovesPaidRemindersAndKeepsOtherApps() async {
    let center = FakeCenter(pending: ["bill-reminder-bill:paid:2026-12-08", "bill-reminder-bill:netflix:2026-12-09", "someone-else"])
    let netflix = reminder("bill:netflix:2026-12-09", title: "Netflix", due: "2026-12-09", remind: "2026-12-07")
    let rent = reminder("bill:rent:2026-12-26", title: "Rent", due: "2026-12-26", remind: "2026-12-23", amount: 2_500_000)
    await BillReminderScheduler.reschedule([netflix, rent], now: kolkata("2026-12-06", hour: 10), timezone: "Asia/Kolkata", money: inr, center: center)
    #expect(await center.pendingIdentifiers() == ["bill-reminder-bill:netflix:2026-12-09", "bill-reminder-bill:rent:2026-12-26", "someone-else"])
    await BillReminderScheduler.reschedule([], now: kolkata("2026-12-06", hour: 10), timezone: "Asia/Kolkata", money: inr, center: center)
    #expect(await center.pendingIdentifiers() == ["someone-else"])
}

@Test func removeAllClearsPendingAndDeliveredReminders() async {
    let center = FakeCenter(pending: ["bill-reminder-x", "other"], delivered: ["bill-reminder-y", "other-delivered"])
    await BillReminderScheduler.removeAll(center: center)
    #expect(await center.pendingIdentifiers() == ["other"])
    #expect(await center.deliveredIdentifiers() == ["other-delivered"])
}
