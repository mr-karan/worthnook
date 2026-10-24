import Foundation

// Every figure and state is the server's; these types only carry them, as server/webapp/src/api/budget.ts does.

public enum TargetBehavior: String, Codable, Sendable, CaseIterable, Hashable {
    case setAside = "set_aside"
    case refill
}

public enum CategoryTarget: Codable, Sendable, Hashable {
    /// `dueDay` is 1...31, or nil for "by the end of the month".
    case monthly(behavior: TargetBehavior, amountCents: Int, dueDay: Int?)
    /// `weekday` is 0 (Sunday) ... 6 (Saturday).
    case weekly(behavior: TargetBehavior, amountCents: Int, weekday: Int)
    /// `repeatMonths` is 1...120, or nil for a one-off date.
    case byDate(amountCents: Int, dueDate: LedgerDate, repeatMonths: Int?)

    public var amountCents: Int {
        switch self {
        case .monthly(_, let amount, _), .weekly(_, let amount, _), .byDate(let amount, _, _): amount
        }
    }

    private enum CodingKeys: String, CodingKey { case kind, behavior, amountCents, dueDay, weekday, dueDate, repeatMonths }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        let amount = try container.decode(Int.self, forKey: .amountCents)
        switch kind {
        case "monthly":
            self = .monthly(behavior: try container.decode(TargetBehavior.self, forKey: .behavior), amountCents: amount,
                            dueDay: try container.decodeIfPresent(Int.self, forKey: .dueDay))
        case "weekly":
            self = .weekly(behavior: try container.decode(TargetBehavior.self, forKey: .behavior), amountCents: amount,
                           weekday: try container.decode(Int.self, forKey: .weekday))
        case "by_date":
            self = .byDate(amountCents: amount, dueDate: try container.decode(LedgerDate.self, forKey: .dueDate),
                           repeatMonths: try container.decodeIfPresent(Int.self, forKey: .repeatMonths))
        default:
            throw DecodingError.dataCorruptedError(forKey: .kind, in: container, debugDescription: "Unknown target kind \(kind)")
        }
    }

    /// The server's strict body schema requires the nullable keys, so `dueDay` and `repeatMonths` encode an explicit null.
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .monthly(let behavior, let amount, let dueDay):
            try container.encode("monthly", forKey: .kind)
            try container.encode(behavior, forKey: .behavior)
            try container.encode(amount, forKey: .amountCents)
            if let dueDay { try container.encode(dueDay, forKey: .dueDay) } else { try container.encodeNil(forKey: .dueDay) }
        case .weekly(let behavior, let amount, let weekday):
            try container.encode("weekly", forKey: .kind)
            try container.encode(behavior, forKey: .behavior)
            try container.encode(amount, forKey: .amountCents)
            try container.encode(weekday, forKey: .weekday)
        case .byDate(let amount, let dueDate, let repeatMonths):
            try container.encode("by_date", forKey: .kind)
            try container.encode(amount, forKey: .amountCents)
            try container.encode(dueDate, forKey: .dueDate)
            if let repeatMonths { try container.encode(repeatMonths, forKey: .repeatMonths) } else { try container.encodeNil(forKey: .repeatMonths) }
        }
    }
}

public struct TargetProgress: Codable, Sendable, Hashable {
    public let neededCents: Int
    public let toGoCents: Int
    public let dueDate: LedgerDate?
    public let expired: Bool
}

/// `overspentCard` is card debt, not a cash deficit, so it does not come out of Ready to Assign.
public enum CategoryStatus: String, Codable, Sendable, CaseIterable, Hashable {
    case overspent
    case overspentCard = "overspent_card"
    case underfunded, funded, empty

    public var isOverspent: Bool { self == .overspent || self == .overspentCard }
}

public struct BudgetCategoryPlan: Codable, Sendable, Identifiable, Hashable {
    public let categoryId: String
    public let categoryName: String
    public let assignedCents: Int
    public let activityCents: Int
    public let availableCents: Int
    public let spendingCents: Int
    public let monthLeftCents: Int
    public let upcomingCents: Int
    public let isCreditCardPayment: Bool
    public let cashOverspentCents: Int
    public let creditOverspentCents: Int
    public let target: CategoryTarget?
    public let targetProgress: TargetProgress?
    public let status: CategoryStatus
    /// Nil from a server older than the spending bar; the app then draws no bar rather than failing the plan.
    public let spend: SpendProgress?

    public var id: String { categoryId }
}

/// The spending bar, decided by the server; the app draws it and decides nothing.
public struct SpendProgress: Codable, Sendable, Hashable {
    public enum State: String, Codable, Sendable, Hashable { case none, under, met, over }
    /// What the category had this month: spending plus Available.
    public let budgetCents: Int
    /// Spending as a whole percent of `budgetCents`; above 100 when overspent, nil with no budget.
    public let percent: Int?
    public let state: State
}

public struct BudgetTotals: Codable, Sendable, Hashable {
    public let assignedCents: Int
    public let activityCents: Int
    public let spendingCents: Int
    public let monthLeftCents: Int
    public let availableCents: Int
}

public struct BudgetGroupPlan: Codable, Sendable, Identifiable, Hashable {
    public let groupId: String
    public let groupName: String
    public let categories: [BudgetCategoryPlan]
    public let totals: BudgetTotals
    public var id: String { groupId }
}

public struct BudgetPeriod: Codable, Sendable, Hashable {
    public let startDate: LedgerDate
    public let endDate: LedgerDate
    public let elapsedDays: Int
    public let totalDays: Int
}

public struct BudgetPlan: Codable, Sendable, Hashable {
    /// `YYYY-MM`.
    public let month: String
    public let period: BudgetPeriod
    public let readyToAssign: Int
    public let groups: [BudgetGroupPlan]
    public let totals: BudgetTotals
    public let targetsNeededCents: Int
    public let underfundedCents: Int

    public func category(_ id: String) -> BudgetCategoryPlan? {
        for group in groups { if let row = group.categories.first(where: { $0.categoryId == id }) { return row } }
        return nil
    }
}

public enum AutoAssignStrategy: String, Codable, Sendable, CaseIterable, Hashable {
    case underfunded
    case assignedLastMonth = "assigned_last_month"
    case spentLastMonth = "spent_last_month"
    case averageAssigned = "average_assigned"
    case averageSpent = "average_spent"
    case resetAvailable = "reset_available"
    case resetAssigned = "reset_assigned"
}

public struct AutoAssignPreview: Codable, Sendable, Hashable {
    public struct Entry: Codable, Sendable, Hashable {
        public let strategy: AutoAssignStrategy
        public let deltaCents: Int
    }
    public let strategies: [Entry]

    public func deltaCents(for strategy: AutoAssignStrategy) -> Int? {
        strategies.first(where: { $0.strategy == strategy })?.deltaCents
    }
}

public enum BudgetMonth {
    public static func adding(_ months: Int, to month: String) -> String? {
        let parts = month.split(separator: "-")
        guard parts.count == 2, parts[0].count == 4, parts[1].count == 2,
              let year = Int(parts[0]), let number = Int(parts[1]), (1...12).contains(number) else { return nil }
        let index = year * 12 + (number - 1) + months
        let (newYear, newMonth) = (index.quotientAndRemainder(dividingBy: 12))
        guard newYear > 0 else { return nil }
        return String(format: "%04d-%02d", newYear, newMonth + 1)
    }

    public static func title(_ month: String) -> String {
        let parts = month.split(separator: "-")
        guard parts.count == 2, let number = Int(parts[1]), (1...12).contains(number) else { return month }
        return "\(PlanWording.monthNames[number - 1]) \(parts[0])"
    }
}

struct AssignBody: Encodable, Sendable { let categoryId: String; let month: String; let assignedCents: Int }
struct MoveBody: Encodable, Sendable {
    let month: String; let fromCategoryId: String?; let toCategoryId: String; let amountCents: Int
    private enum CodingKeys: String, CodingKey { case month, fromCategoryId, toCategoryId, amountCents }
    /// `fromCategoryId` is required and nullable: null takes the money from Ready to Assign.
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(month, forKey: .month)
        if let fromCategoryId { try container.encode(fromCategoryId, forKey: .fromCategoryId) } else { try container.encodeNil(forKey: .fromCategoryId) }
        try container.encode(toCategoryId, forKey: .toCategoryId)
        try container.encode(amountCents, forKey: .amountCents)
    }
}
struct TargetBody: Encodable, Sendable { let month: String; let target: CategoryTarget }
struct AutoAssignBody: Encodable, Sendable { let month: String; let strategy: AutoAssignStrategy; let categoryIds: [String]? }
