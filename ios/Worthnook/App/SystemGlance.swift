import AppIntents
import CoreSpotlight
import OSLog
import UserNotifications
import WorthnookKit

private let log = Logger(subsystem: "dev.mrkaran.worthnook", category: "glance")

/// Local card bill reminders from the server's `actions.cardBills`. Nothing is
/// stored: each refresh replaces the pending set with what the bills ask for.
enum CardBillReminderScheduler {
    static func reschedule(_ bills: [Standing.CardBill], timezone: String, money: MoneyFormatter) async {
        let center = UNUserNotificationCenter.current()
        let planned = CardBillReminders.plan(bills: bills, now: Date(), timezone: timezone, money: money)
        let pending = await center.pendingNotificationRequests().map(\.identifier)
        let stale = CardBillReminders.stale(pending: pending, planned: planned)
        center.removePendingNotificationRequests(withIdentifiers: stale)
        for reminder in planned {
            let content = UNMutableNotificationContent()
            content.title = reminder.title
            content.body = reminder.body
            content.sound = .default
            let trigger = UNCalendarNotificationTrigger(dateMatching: reminder.fireAt, repeats: false)
            do { try await center.add(UNNotificationRequest(identifier: reminder.identifier, content: content, trigger: trigger)) }
            catch { log.error("Card bill reminder \(reminder.identifier, privacy: .public) not scheduled: \(error.localizedDescription, privacy: .public)") }
        }
        log.info("Card bill reminders: \(planned.map(\.identifier), privacy: .public) scheduled, \(stale.count) removed")
    }

    static func removeAll() async {
        let center = UNUserNotificationCenter.current()
        let ours = { (ids: [String]) in ids.filter { $0.hasPrefix(CardBillReminders.identifierPrefix) } }
        center.removePendingNotificationRequests(withIdentifiers: ours(await center.pendingNotificationRequests().map(\.identifier)))
        center.removeDeliveredNotifications(withIdentifiers: ours(await center.deliveredNotifications().map(\.request.identifier)))
    }
}

/// Category names for Spotlight and the Siri phrase. Names only; a figure is
/// read from the server when someone asks for it.
enum CategoryIndex {
    static func update(_ entities: [CategoryEntity]) async {
        do {
            try await CSSearchableIndex.default().deleteAppEntities(ofType: CategoryEntity.self)
            try await CSSearchableIndex.default().indexAppEntities(entities)
        } catch {
            log.error("Category index not updated: \(error.localizedDescription, privacy: .public)")
        }
        WorthnookShortcuts.updateAppShortcutParameters()
    }

    static func removeAll() async {
        try? await CSSearchableIndex.default().deleteAppEntities(ofType: CategoryEntity.self)
        WorthnookShortcuts.updateAppShortcutParameters()
    }
}
