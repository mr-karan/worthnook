import Foundation

/// Worded as the web's `planStatus.tsx`; each states a server figure or `status` and none decides a state.
public struct PlanWording: Sendable {
    public let money: MoneyFormatter
    public init(money: MoneyFormatter) { self.money = money }

    static let monthNames = ["January", "February", "March", "April", "May", "June",
                             "July", "August", "September", "October", "November", "December"]
    static let weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

    public static func weekdayName(_ weekday: Int) -> String { weekdays.indices.contains(weekday) ? weekdays[weekday] : "" }

    public static func ordinal(_ day: Int) -> String {
        let tens = day % 100
        if (11...13).contains(tens) { return "\(day)th" }
        switch day % 10 {
        case 1: return "\(day)st"
        case 2: return "\(day)nd"
        case 3: return "\(day)rd"
        default: return "\(day)th"
        }
    }

    public static func shortDate(_ date: LedgerDate) -> String {
        let text = date.rawValue
        guard let month = Int(text.dropFirst(5).prefix(2)), let day = Int(text.suffix(2)) else { return text }
        return "\(day) \(monthNames[month - 1].prefix(3))"
    }

    public static func statusLabel(_ status: CategoryStatus) -> String {
        switch status {
        case .overspent: "Overspent"
        case .overspentCard: "Overspent on card"
        case .underfunded: "Needs money"
        case .funded: "Target met"
        case .empty: "Empty"
        }
    }

    public static func strategyLabel(_ strategy: AutoAssignStrategy) -> String {
        switch strategy {
        case .underfunded: "Fund underfunded targets"
        case .assignedLastMonth: "Assigned last month"
        case .spentLastMonth: "Spent last month"
        case .averageAssigned: "Average assigned"
        case .averageSpent: "Average spent"
        case .resetAvailable: "Reset available to zero"
        case .resetAssigned: "Reset assigned to zero"
        }
    }

    public func targetSentence(_ target: CategoryTarget) -> String {
        switch target {
        case .monthly(let behavior, let amount, let dueDay):
            let due = dueDay.map { " by the \(Self.ordinal($0))" } ?? ""
            return "\(Self.verb(behavior)) \(money.format(amount)) each month\(due)"
        case .weekly(let behavior, let amount, let weekday):
            return "\(Self.verb(behavior)) \(money.format(amount)) every \(Self.weekdayName(weekday))"
        case .byDate(let amount, let dueDate, let repeatMonths):
            let repeating: String = switch repeatMonths {
            case nil: ""
            case 12: ", every year"
            case 1: ", every month"
            case let months?: ", every \(months) months"
            }
            return "Have \(money.format(amount)) by \(Self.shortDate(dueDate))\(repeating)"
        }
    }

    public func categoryNote(_ category: BudgetCategoryPlan) -> String? {
        let progress = category.targetProgress
        switch category.status {
        case .overspent:
            return "Overspent \(money.format(-category.availableCents))"
        case .overspentCard:
            return "Overspent on card \(money.format(category.creditOverspentCents))"
        case .underfunded:
            guard let progress else { return nil }
            let due: String
            if let dueDate = progress.dueDate { due = " by \(Self.shortDate(dueDate))" }
            else if case .monthly(_, _, let dueDay?) = category.target { due = " by the \(Self.ordinal(dueDay))" }
            else { due = " this month" }
            return "\(money.format(progress.toGoCents)) more needed\(due)"
        case .funded:
            if progress?.expired == true { return "Target date passed" }
            return progress == nil ? nil : "Target met"
        case .empty:
            return nil
        }
    }

    /// The words beside a spending bar; every amount is a server figure and the state is the server's.
    public func spendLine(_ category: BudgetCategoryPlan) -> String? {
        guard let spend = category.spend else { return nil }
        let spent = money.format(category.spendingCents)
        let budget = money.format(spend.budgetCents)
        switch spend.state {
        case .none: return nil
        case .met: return "\(spent) of \(budget) · Met"
        case .under: return "\(spent) of \(budget) · \(spend.percent ?? 0)%"
        case .over:
            // The row's pill already shows how far over; the line keeps to one row.
            guard let percent = spend.percent else { return "\(spent) spent, nothing budgeted" }
            return "\(spent) of \(budget) · \(percent)%"
        }
    }

    public static func availableLabel(_ category: BudgetCategoryPlan) -> String {
        statusLabel(category.status)
    }

    private static func verb(_ behavior: TargetBehavior) -> String {
        behavior == .setAside ? "Set aside" : "Refill up to"
    }
}
