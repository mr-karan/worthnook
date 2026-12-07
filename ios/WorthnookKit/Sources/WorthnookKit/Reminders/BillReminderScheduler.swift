import Foundation
#if canImport(UserNotifications)
import UserNotifications
#endif

/// One local notification the phone will show, worded from a server `BillReminder`.
public struct PlannedReminder: Hashable, Sendable {
    public let identifier: String
    /// 09:00 household time on the server's `remindDate`.
    public let fireAt: DateComponents
    public let title: String
    public let body: String
}

/// Where reminders go; the system center in the app, a fake in tests.
public protocol ReminderCenter: Sendable {
    func pendingIdentifiers() async -> [String]
    func deliveredIdentifiers() async -> [String]
    func removePending(_ identifiers: [String]) async
    func removeDelivered(_ identifiers: [String]) async
    func schedule(_ reminder: PlannedReminder) async throws
}

/// Holds no bill: each refresh replaces the pending reminders with what `bootstrap.bills.reminders` asks for,
/// so a bill paid or deleted since loses its reminder and a new due date gets one.
public enum BillReminderScheduler {
    public static let identifierPrefix = "bill-reminder-"
    static let hour = 9

    public static func plan(_ reminders: [BillReminder], now: Date, timezone: String, money: MoneyFormatter) -> [PlannedReminder] {
        let household = HouseholdCalendar(timezone: timezone)
        let calendar = household.calendar
        return reminders.compactMap { reminder in
            var fireAt = calendar.dateComponents([.year, .month, .day], from: household.date(reminder.remindDate))
            fireAt.hour = hour
            fireAt.minute = 0
            fireAt.calendar = calendar
            fireAt.timeZone = calendar.timeZone
            // A reminder whose time has passed gets none: the Bills tab already shows it.
            guard let fireDate = calendar.date(from: fireAt), fireDate > now else { return nil }
            let state = reminder.covered ? "Covered by the plan." : "Short by \(money.format(reminder.shortCents))."
            // The server titles a card reminder "<card> payment", so both kinds read "<title> due <date>".
            return PlannedReminder(identifier: identifierPrefix + reminder.id,
                                   fireAt: fireAt,
                                   title: "\(reminder.title) due \(PlanWording.shortDate(reminder.dueDate))",
                                   body: "\(money.format(reminder.amountCents)). \(state)")
        }
    }

    /// Ours and no longer planned: paid, deleted, or moved to another date.
    public static func stale(pending: [String], planned: [PlannedReminder]) -> [String] {
        let keep = Set(planned.map(\.identifier))
        return pending.filter { $0.hasPrefix(identifierPrefix) && !keep.contains($0) }
    }

    @discardableResult
    public static func reschedule(_ reminders: [BillReminder], now: Date = Date(), timezone: String, money: MoneyFormatter,
                                  center: some ReminderCenter) async -> [PlannedReminder] {
        let planned = plan(reminders, now: now, timezone: timezone, money: money)
        await center.removePending(stale(pending: await center.pendingIdentifiers(), planned: planned))
        for reminder in planned { try? await center.schedule(reminder) }
        return planned
    }

    public static func removeAll(center: some ReminderCenter) async {
        let ours = { (ids: [String]) in ids.filter { $0.hasPrefix(identifierPrefix) } }
        await center.removePending(ours(await center.pendingIdentifiers()))
        await center.removeDelivered(ours(await center.deliveredIdentifiers()))
    }
}

#if canImport(UserNotifications)
/// The phone's notification center; every call reads `current()` so the type holds no state.
public struct SystemReminderCenter: ReminderCenter {
    public init() {}
    public func pendingIdentifiers() async -> [String] { await UNUserNotificationCenter.current().pendingNotificationRequests().map(\.identifier) }
    public func deliveredIdentifiers() async -> [String] { await UNUserNotificationCenter.current().deliveredNotifications().map(\.request.identifier) }
    public func removePending(_ identifiers: [String]) async { UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: identifiers) }
    public func removeDelivered(_ identifiers: [String]) async { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: identifiers) }
    public func schedule(_ reminder: PlannedReminder) async throws {
        let content = UNMutableNotificationContent()
        content.title = reminder.title
        content.body = reminder.body
        content.sound = .default
        content.userInfo = ["destination": "bills"]
        let trigger = UNCalendarNotificationTrigger(dateMatching: reminder.fireAt, repeats: false)
        try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: reminder.identifier, content: content, trigger: trigger))
    }
}
#endif
