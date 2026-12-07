import Foundation

public struct LedgerDate: RawRepresentable, Codable, Hashable, Comparable, Sendable, CustomStringConvertible {
    public let rawValue: String
    public var description: String { rawValue }
    public init?(rawValue: String) {
        guard rawValue.utf8.count == 10, rawValue.utf8.enumerated().allSatisfy({ index, byte in
            (index == 4 || index == 7) ? byte == 45 : (48...57).contains(byte)
        }), let year = Int(rawValue.prefix(4)), let month = Int(rawValue.dropFirst(5).prefix(2)),
        let day = Int(rawValue.suffix(2)), year > 0, (1...12).contains(month),
        day > 0, day <= [31, year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] else { return nil }
        self.rawValue = rawValue
    }
    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        guard let date = Self(rawValue: raw) else { throw DecodingError.dataCorruptedError(in: container, debugDescription: "Invalid ledger date") }
        self = date
    }
    public func encode(to encoder: Encoder) throws { var container = encoder.singleValueContainer(); try container.encode(rawValue) }
    public static func < (lhs: LedgerDate, rhs: LedgerDate) -> Bool { lhs.rawValue < rhs.rawValue }
}

/// A PATCH field: omitted when nil, `.clear` sends an explicit null, `.set` sends the value.
public enum Edit<Value: Encodable & Sendable>: Sendable {
    case set(Value)
    case clear

    public init(_ value: Value?) { self = value.map(Edit.set) ?? .clear }
}

extension KeyedEncodingContainer {
    mutating func encode<Value>(_ edit: Edit<Value>?, forKey key: Key) throws {
        switch edit {
        case nil: break
        case .clear?: try encodeNil(forKey: key)
        case .set(let value)?: try encode(value, forKey: key)
        }
    }

    /// The server's strict schemas read null as "none", so a nullable field is always sent.
    mutating func encodeNullable<Value: Encodable>(_ value: Value?, forKey key: Key) throws {
        if let value { try encode(value, forKey: key) } else { try encodeNil(forKey: key) }
    }
}

public struct Health: Codable, Sendable { public let status: String; public let version: String; public let revision: String; public let db: Bool }

/// The one person this server belongs to.
public struct Owner: Codable, Sendable, Hashable, Identifiable {
    public let id: String
    public let username: String
    public let name: String
    public init(id: String, username: String, name: String) { self.id = id; self.username = username; self.name = name }
}

/// `GET /api/v1/auth/status`, readable without a session.
public struct AuthStatus: Codable, Sendable, Equatable {
    public struct Who: Codable, Sendable, Equatable { public let username: String; public let name: String }
    public let setupRequired: Bool
    public let loggedIn: Bool
    public let owner: Who?
    public let currencyCode: String
    public let minorDigits: Int
    public let salaryDay: Int
    public let timezone: String
    public let aiEnabled: Bool
}

/// `GET /settings` sends the first four; `aiEnabled` rides along only in bootstrap.
public struct LedgerSettings: Codable, Sendable, Equatable {
    public let currencyCode: String
    public let minorDigits: Int
    public let salaryDay: Int
    public let timezone: String
    public let aiEnabled: Bool?
}

public struct SettingsPatch: Encodable, Sendable {
    public var salaryDay: Int?
    public var timezone: String?
    public init(salaryDay: Int? = nil, timezone: String? = nil) { self.salaryDay = salaryDay; self.timezone = timezone }
}

public enum AccountKind: String, Codable, Sendable, CaseIterable, Identifiable, Hashable {
    case checking, savings
    case creditCard = "credit_card"
    case cash

    public var id: String { rawValue }
    public var label: String {
        switch self {
        case .checking: "Checking"
        case .savings: "Savings"
        case .creditCard: "Credit card"
        case .cash: "Cash"
        }
    }
    public var symbol: String {
        switch self {
        case .checking, .savings: "building.columns"
        case .creditCard: "creditcard"
        case .cash: "wallet.pass"
        }
    }
}

public struct Account: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let kind: AccountKind
    public let last4: String?
    public let openingBalanceCents: Int
    /// Card billing days, 1...31; a day past the month's end means its last day.
    public let statementDay: Int?
    public let paymentDueDay: Int?
    public let archived: Bool
    public let sortOrder: Int
    public let createdAt: Int
    public let balanceCents: Int
    public let clearedBalanceCents: Int
    public let unclearedBalanceCents: Int
}

/// One shape for create and full edit: every nullable field is sent, so clearing a card day is a write, not an omission.
public struct AccountDraft: Encodable, Sendable {
    public var name: String
    public var kind: AccountKind
    public var last4: String?
    public var openingBalanceCents: Int
    public var statementDay: Int?
    public var paymentDueDay: Int?
    public var archived: Bool

    public init(name: String, kind: AccountKind, last4: String? = nil, openingBalanceCents: Int = 0,
                statementDay: Int? = nil, paymentDueDay: Int? = nil, archived: Bool = false) {
        self.name = name; self.kind = kind; self.last4 = last4; self.openingBalanceCents = openingBalanceCents
        self.statementDay = statementDay; self.paymentDueDay = paymentDueDay; self.archived = archived
    }

    private enum CodingKeys: String, CodingKey { case name, kind, last4, openingBalanceCents, statementDay, paymentDueDay, archived }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(name, forKey: .name)
        try container.encode(kind, forKey: .kind)
        try container.encodeNullable(last4, forKey: .last4)
        try container.encode(openingBalanceCents, forKey: .openingBalanceCents)
        try container.encodeNullable(kind == .creditCard ? statementDay : nil, forKey: .statementDay)
        try container.encodeNullable(kind == .creditCard ? paymentDueDay : nil, forKey: .paymentDueDay)
        try container.encode(archived, forKey: .archived)
    }
}

public struct CategoryGroup: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let isIncome: Bool
    public let sortOrder: Int
}

public struct Category: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let groupId: String
    public let name: String
    public let color: Int?
    public let icon: String?
    public let hidden: Bool
    public let sortOrder: Int
}

public struct CategoryGroupInput: Encodable, Sendable {
    public var name: String
    public var isIncome: Bool
    public init(name: String, isIncome: Bool = false) { self.name = name; self.isIncome = isIncome }
}

public struct CategoryInput: Encodable, Sendable {
    public var name: String
    public var groupId: String
    public init(name: String, groupId: String) { self.name = name; self.groupId = groupId }
}

public struct CategoryPatch: Encodable, Sendable {
    public var name: String?
    public var groupId: String?
    public var hidden: Bool?
    public init(name: String? = nil, groupId: String? = nil, hidden: Bool? = nil) { self.name = name; self.groupId = groupId; self.hidden = hidden }
}

/// `transfer` is a synthetic transfer leg; `recurrence` a booked bill.
public enum TransactionOrigin: String, Codable, Sendable {
    case manual, transfer, recurrence
}

public struct Transaction: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let accountId: String
    public let categoryId: String?
    public let payeeName: String?
    public let amountCents: Int
    public let date: LedgerDate
    public let occurredAt: Int?
    public let notes: String?
    public let cleared: Bool
    public let origin: TransactionOrigin
    public let transferAccountId: String?
    public let transferGroupId: String?
    public let recurrenceId: String?
    public let createdAt: Int
    public let updatedAt: Int

    public var isTransfer: Bool { transferAccountId != nil }
}

public struct TransactionEnvelope: Codable, Sendable { public let transaction: Transaction }

public struct SearchPage: Codable, Sendable { public let transactions: [Transaction]; public let nextCursor: String? }

public struct SearchQuery: Sendable, Hashable {
    public var query: String?
    public var startDate: LedgerDate?
    public var endDate: LedgerDate?
    public var accountIds: [String] = []
    public var categoryIds: [String] = []
    public var uncategorised = false
    public var cursor: String?
    public var limit: Int?
    public init() {}

    /// Repeated filters send one name per value, as the server's `getAll` reads them.
    public var parameters: [URLQueryItem] {
        var items: [URLQueryItem] = []
        func add(_ name: String, _ value: String?) { if let value { items.append(URLQueryItem(name: name, value: value)) } }
        add("query", query.flatMap { $0.isEmpty ? nil : $0 })
        add("startDate", startDate?.rawValue)
        add("endDate", endDate?.rawValue)
        for id in accountIds { add("accountId", id) }
        for id in categoryIds { add("categoryId", id) }
        if uncategorised { add("uncategorised", "true") }
        add("cursor", cursor)
        add("limit", limit.map(String.init))
        return items
    }
}

/// `POST /transactions`. A transfer names `transferAccountId` and no category; the server writes the other leg.
public struct TransactionInput: Encodable, Sendable {
    public var accountId: String
    public var amountCents: Int
    public var date: LedgerDate
    public var categoryId: String?
    public var payeeName: String?
    public var notes: String?
    public var transferAccountId: String?
    public init(accountId: String, amountCents: Int, date: LedgerDate, categoryId: String? = nil, payeeName: String? = nil,
                notes: String? = nil, transferAccountId: String? = nil) {
        self.accountId = accountId; self.amountCents = amountCents; self.date = date; self.categoryId = categoryId
        self.payeeName = payeeName; self.notes = notes; self.transferAccountId = transferAccountId
    }
}

/// `PATCH /transactions/{id}`. A category change teaches the server's payee memory.
public struct TransactionPatch: Encodable, Sendable {
    public var accountId: String?
    public var amountCents: Int?
    public var date: LedgerDate?
    public var categoryId: Edit<String>?
    public var payeeName: Edit<String>?
    public var notes: Edit<String>?
    public var cleared: Bool?
    public init() {}

    private enum CodingKeys: String, CodingKey { case accountId, amountCents, date, categoryId, payeeName, notes, cleared }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(accountId, forKey: .accountId)
        try container.encodeIfPresent(amountCents, forKey: .amountCents)
        try container.encodeIfPresent(date, forKey: .date)
        try container.encode(categoryId, forKey: .categoryId)
        try container.encode(payeeName, forKey: .payeeName)
        try container.encode(notes, forKey: .notes)
        try container.encodeIfPresent(cleared, forKey: .cleared)
    }
}

public struct Deleted: Codable, Sendable { public let deleted: Bool; public let id: String }

public enum ConfidenceLevel: String, Codable, Sendable { case high, medium, low }

/// `POST /ai/parse`: a draft for a person to check; nothing is written.
public struct QuickEntryDraft: Codable, Sendable, Equatable {
    public enum PayeeSource: String, Codable, Sendable { case payeeMemory = "payee_memory", model }
    public enum CategorySource: String, Codable, Sendable {
        case payeeMemory = "payee_memory", dictionary, model
        public var label: String {
            switch self {
            case .payeeMemory: "Payee memory"
            case .dictionary: "Dictionary"
            case .model: "Model"
            }
        }
    }
    public let amountCents: Int
    public let isIncome: Bool
    public let payeeName: String?
    public let payeeSource: PayeeSource?
    public let accountHint: String?
    public let accountId: String?
    public let categoryHint: String?
    public let categoryId: String?
    public let categorySource: CategorySource?
    public let notes: String?
    public let date: LedgerDate
    public let confidence: Double
    public let confidenceLevel: ConfidenceLevel
    /// "ungrounded": the amount is not written in the sentence, so a person must check it.
    public let amountGrounding: String
}

struct QuickEntryBody: Encodable, Sendable { let text: String; let today: LedgerDate? }
