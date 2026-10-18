import Foundation

/// One local reminder for one unpaid card bill. The phone holds no bill: it
/// words the server's `actions.cardBills` row and asks iOS to show it later.
public struct CardBillReminder: Hashable, Sendable {
    public let identifier: String
    /// 09:00 household time, three days before the due date.
    public let fireAt: DateComponents
    public let title: String
    public let body: String
}

public enum CardBillReminders {
    public static let identifierPrefix = "card-bill-"
    static let leadDays = 3
    static let hour = 9

    /// Stable per account and due date, so rescheduling replaces a reminder
    /// instead of adding a second one.
    public static func identifier(accountId: String, dueDate: LedgerDate) -> String {
        "\(identifierPrefix)\(accountId)-\(dueDate.rawValue)"
    }

    /// The reminders the server's bills ask for now. An overdue bill, or one
    /// whose reminder time has passed, gets none: Home already shows it.
    public static func plan(bills: [Standing.CardBill], now: Date, timezone: String, money: MoneyFormatter) -> [CardBillReminder] {
        let calendar = HouseholdCalendar(timezone: timezone).calendar
        return bills.compactMap { bill in
            guard bill.state != .overdue else { return nil }
            let due = HouseholdCalendar(timezone: timezone).date(bill.dueDate)
            guard let day = calendar.date(byAdding: .day, value: -leadDays, to: due) else { return nil }
            var fireAt = calendar.dateComponents([.year, .month, .day], from: day)
            fireAt.hour = hour
            fireAt.minute = 0
            fireAt.calendar = calendar
            fireAt.timeZone = calendar.timeZone
            guard let fireDate = calendar.date(from: fireAt), fireDate > now else { return nil }
            let state = switch bill.state {
            case .covered: "Covered."
            case .short, .overdue: "Short by \(money.format(bill.shortCents))."
            case .notInPlan: "Not in the plan."
            }
            return CardBillReminder(identifier: identifier(accountId: bill.accountId, dueDate: bill.dueDate),
                                    fireAt: fireAt,
                                    title: "\(bill.name) bill due \(PlanWording.shortDate(bill.dueDate))",
                                    body: "\(money.format(bill.owedCents)) owed. \(state)")
        }
    }

    public static func stale(pending: [String], planned: [CardBillReminder]) -> [String] {
        let keep = Set(planned.map(\.identifier))
        return pending.filter { $0.hasPrefix(identifierPrefix) && !keep.contains($0) }
    }
}
