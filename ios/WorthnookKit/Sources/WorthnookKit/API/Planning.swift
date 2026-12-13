import Foundation

/// Omission asks the server to suggest funding. An explicit null selects Ready to Assign.
public enum FundingSource: Hashable, Sendable {
    case suggested, ready, category(String)
}

public enum PlanScenario: Encodable, Hashable, Sendable {
    case payday
    case purchase(categoryId: String, amountCents: Int, source: FundingSource, months: Int = 1)
    case cover(categoryId: String, amountCents: Int, source: FundingSource)

    private enum Keys: CodingKey { case kind, categoryId, amountCents, fromCategoryId, months }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: Keys.self)
        switch self {
        case .payday:
            try values.encode("payday", forKey: .kind)
        case .purchase(let id, let amount, let source, _), .cover(let id, let amount, let source):
            if case .purchase(_, _, _, let months) = self {
                try values.encode("purchase", forKey: .kind)
                if months > 1 { try values.encode(months, forKey: .months) }
            } else {
                try values.encode("cover", forKey: .kind)
            }
            try values.encode(id, forKey: .categoryId)
            try values.encode(amount, forKey: .amountCents)
            switch source {
            case .suggested: break
            case .ready: try values.encodeNil(forKey: .fromCategoryId)
            case .category(let id): try values.encode(id, forKey: .fromCategoryId)
            }
        }
    }
}

public struct PlanPreview: Decodable, Sendable {
    public struct Change: Decodable, Sendable, Identifiable {
        public let categoryId: String
        public let categoryName: String
        public let beforeCents: Int
        public let afterCents: Int
        public let goalDelayDays: Int?
        public let monthlyPaceCents: Int?
        public var id: String { categoryId }
    }

    public let month: String
    public let revision: String
    public let purchaseTotalCents: Int?
    public let readyBeforeCents: Int
    public let readyAfterCents: Int
    public let changes: [Change]
    public let shortCents: Int
    public let warnings: [String]
    public let canApply: Bool
}

public struct CashFlow: Decodable, Sendable {
    public struct Balance: Decodable, Sendable { public let id: String; public let name: String; public let kind: String }
    public let accounts: [Balance]
    public struct Event: Decodable, Sendable {
        public var occurrence: String { "\(kind):\(id):\(date.rawValue)" }
        public let id: String
        public let accountId: String
        public let kind: String
        public let date: LedgerDate
        public let name: String
        public let amountCents: Int
        public let projectedBalanceCents: Int
        public let withoutIncomeCents: Int
    }

    public let today: LedgerDate
    public let through: LedgerDate
    public let events: [Event]
}

public struct AccountReview: Decodable, Sendable {
    public struct Entry: Identifiable, Decodable, Sendable {
        public let id: String
        public let date: LedgerDate
        public let name: String
        public let amountCents: Int
        public let cleared: Bool
    }

    public let accountId: String
    public let clearedBalanceCents: Int
    public let revision: String
    public let entries: [Entry]
}
