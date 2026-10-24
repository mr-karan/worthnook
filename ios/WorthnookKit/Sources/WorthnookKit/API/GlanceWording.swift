import Foundation

/// Each phrase states a server figure or the server's state word; none decides a state.
public struct GlanceWording: Sendable {
    public let money: MoneyFormatter
    public init(money: MoneyFormatter) { self.money = money }

    public static func readyToAssignLabel(_ state: Standing.ReadyToAssign.State) -> String {
        switch state {
        case .unassigned: "Ready to Assign"
        case .assigned: "All money assigned"
        case .overAssigned: "Assigned more than you have"
        }
    }

    /// One short phrase per kind of thing Home lists under "Needs your attention", most urgent first.
    public static func needsYouLines(_ actions: Standing.Actions) -> [String] {
        let overdue = actions.cardBills.filter { $0.state == .overdue }.count
        let short = actions.cardBills.filter { $0.state == .short }.count
        let messages = actions.bankMessages.count
        return [
            actions.overspent.cents > 0 ? "\(actions.overspent.categories.count) overspent" : nil,
            overdue > 0 ? (overdue == 1 ? "1 bill overdue" : "\(overdue) bills overdue") : nil,
            short > 0 ? (short == 1 ? "1 bill short" : "\(short) bills short") : nil,
            messages > 0 ? (messages == 1 ? "1 message to add" : "\(messages) messages to add") : nil,
        ].compactMap { $0 }
    }

    /// Home's row when capture looks off; nil while messages arrive.
    public static func captureAttention(_ capture: Standing.CaptureHealth?) -> (title: String, detail: String)? {
        switch capture?.state {
        case .quiet:
            let days = capture?.daysSince ?? 0
            return ("No bank messages in \(days) \(days == 1 ? "day" : "days")", "Capture may be off. Check the shortcut.")
        case .never: return ("Bank messages are not set up", "One shortcut adds your bank SMS for you.")
        case .active, nil: return nil
        }
    }

    /// The capture guide's status word.
    public static func captureStatus(_ capture: Standing.CaptureHealth) -> String {
        switch capture.state {
        case .active: "Working"
        case .quiet: "Quiet for \(capture.daysSince ?? 0) days"
        case .never: "Not set up"
        }
    }

    public static func needsYou(_ actions: Standing.Actions) -> String? {
        let lines = needsYouLines(actions)
        return lines.isEmpty ? nil : lines.joined(separator: ", ")
    }

    public func left(_ category: BudgetCategoryPlan, compact: Bool = false) -> String {
        let available = category.availableCents
        let amount = compact ? money.formatCompact(abs(available)) : money.format(abs(available))
        return available < 0 ? "\(amount) over" : "\(amount) left"
    }

    public func leftSentence(_ category: BudgetCategoryPlan) -> String {
        let name = category.categoryName
        let available = category.availableCents
        if available < 0 {
            let over = money.format(-available)
            return category.status == .overspentCard
                ? "\(name) is \(over) over this month, on a card."
                : "\(name) is \(over) over this month."
        }
        if available == 0 { return "\(name) has nothing left this month." }
        return "\(name) has \(money.format(available)) left this month."
    }

    public static func notInPlan(_ name: String) -> String {
        "\(name) is not in this month's plan."
    }

    public static func staleLabel(_ fetchedAt: Date) -> String {
        "From \(fetchedAt.formatted(date: .omitted, time: .shortened)) · server unreachable"
    }
}
