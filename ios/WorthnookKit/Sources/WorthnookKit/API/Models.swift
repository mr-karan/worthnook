import Foundation

public struct LedgerDate: RawRepresentable, Codable, Hashable, Sendable, CustomStringConvertible {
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
        let raw = try decoder.singleValueContainer().decode(String.self)
        guard let date = Self(rawValue: raw) else { throw DecodingError.dataCorruptedError(in: try decoder.singleValueContainer(), debugDescription: "Invalid ledger date") }
        self = date
    }
    public func encode(to encoder: Encoder) throws { var container = encoder.singleValueContainer(); try container.encode(rawValue) }
}

public struct Health: Codable, Sendable { public let status: String; public let version: String; public let revision: String; public let db: Bool }
public struct User: Codable, Sendable, Identifiable { public let id: String; public let name: String; public let username: String }
public struct Users: Codable, Sendable {
    public let users: [User]
    public let currencyCode: String
    public let minorDigits: Int
    public let timezone: String
    public let aiEnabled: Bool
    /// Absent from a server older than voice notes, which means no voice.
    public let voiceEnabled: Bool?
    public private(set) var currencies: [CurrencyScale]? = nil

    public func minorDigits(for code: String) -> Int? {
        if let scale = currencies?.first(where: { $0.code == code }) { return scale.minorDigits }
        return code == currencyCode ? minorDigits : nil
    }
}
public struct CurrencyScale: Codable, Sendable, Equatable { public let code: String; public let minorDigits: Int }
public struct CurrentUser: Codable, Sendable { public let user: User }
public struct Account: Codable, Sendable, Identifiable {
    public let id: String; public let name: String; public let kind: String; public let balanceCents: Int?; public let openingBalanceCents: Int; public let onBudget: Bool; public let archived: Bool
    /// `balanceCents` is in this currency; only `GET /accounts` sends it and `balancePlanCents`.
    public let currencyCode: String?
    /// In the plan currency: the only balance that may be added across accounts.
    public let balancePlanCents: Int?
}
public struct Category: Codable, Sendable, Identifiable { public let id: String; public let name: String; public let groupId: String; public let hidden: Bool }
public struct CategoryGroup: Codable, Sendable, Identifiable { public let id: String; public let name: String; public let isIncome: Bool; public let sortOrder: Int }
public struct Payee: Codable, Sendable, Identifiable { public let name: String; public let useCount: Int; public var id: String { name } }
public struct Tag: Codable, Sendable, Identifiable { public let id: String; public let name: String; public let color: Int? }
public enum TransactionOrigin: String, Codable, Sendable {
    case manual, sms, statement, mcp, transfer, reconcile, recurrence

    public var label: String {
        switch self {
        case .manual: "Manual"
        case .sms: "Bank message"
        case .statement: "Statement"
        case .mcp: "Assistant"
        case .transfer: "Transfer"
        case .reconcile: "Reconcile"
        case .recurrence: "Recurring"
        }
    }
}
public struct Transaction: Codable, Sendable, Identifiable {
    public let id: String; public let accountId: String; public let categoryId: String?; public let payeeName: String?
    public let amountCents: Int; public let date: LedgerDate; public let occurredAt: Int?; public let notes: String?
    public let cleared: Bool; public let reconciled: Bool?; public let origin: TransactionOrigin; public let originRef: String?
    public let transferAccountId: String?; public let transferGroupId: String?
    public let bookingReference: String?; public let documentReference: String?; public let rewardPointsUsed: Int?
    public let createdAt: Int; public let updatedAt: Int
    public let tags: [Tag]?
    public let editableFields: [String]?

    /// A row read without `editableFields` edits nothing.
    public func canEdit(_ field: String) -> Bool { editableFields?.contains(field) == true }
}
public struct TransactionEnvelope: Codable, Sendable {
    public let transaction: Transaction; public let revision: String?
    /// Only `GET /transactions/{id}` sends it: set when the row reads like a card payment still counted as money.
    public let cardPayment: CardPaymentHint?
}
public struct CardPaymentHint: Codable, Sendable {
    public let signal: CardPaymentSignal
    public let suggestedCounterpartAccountId: String?
    public let counterpartTransactionIds: [String]
}
public struct CardPaymentSignal: Codable, Sendable { public let confidence: String; public let side: String }
public struct RegisterTotals: Codable, Sendable { public let inflowCents: Int; public let outflowCents: Int; public let netCents: Int; public let metricCents: Int?; public let entryCount: Int; public let uncategorizedCount: Int; public let groupNets: [GroupNet] }
public struct GroupNet: Codable, Sendable { public let key: String; public let netCents: Int; public let startDate: LedgerDate?; public let endDate: LedgerDate? }
public struct SearchPage: Codable, Sendable { public let transactions: [Transaction]; public let nextCursor: String?; public let totals: RegisterTotals? }
public struct SearchQuery: Sendable {
    public var query: String?; public var startDate: LedgerDate?; public var endDate: LedgerDate?
    public var accountId: [String] = []; public var categoryId: [String] = []; public var metric: String?
    public var tagId: [String] = []; public var totals: String?
    public var filterPayee: [String] = []; public var filterStatus: [String] = []; public var filterType: [String] = []
    public var filterFlow: String?; public var filterGrouping: String?
    public var excludeCategoryId: [String] = []; public var excludeUncategorised: String?
    public var minAmountCents: Int?; public var maxAmountCents: Int?; public var uncategorised: String?
    public var cursor: String?; public var limit: Int?
    public init() {}
    public var parameters: [URLQueryItem] {
        var items: [URLQueryItem] = []
        func add(_ name: String, _ value: String?) { if let value { items.append(URLQueryItem(name: name, value: value)) } }
        func addMany(_ name: String, _ values: [String]) { for value in values { add(name, value) } }
        add("query", query); add("startDate", startDate?.rawValue); add("endDate", endDate?.rawValue)
        addMany("accountId", accountId); addMany("categoryId", categoryId); add("metric", metric)
        addMany("tagId", tagId); add("totals", totals); addMany("filterPayee", filterPayee)
        addMany("filterStatus", filterStatus); addMany("filterType", filterType)
        add("filterFlow", filterFlow); add("filterGrouping", filterGrouping)
        addMany("excludeCategoryId", excludeCategoryId); add("excludeUncategorised", excludeUncategorised)
        add("minAmountCents", minAmountCents.map(String.init)); add("maxAmountCents", maxAmountCents.map(String.init))
        add("uncategorised", uncategorised); add("cursor", cursor); add("limit", limit.map(String.init))
        return items
    }
}
public struct TransactionInput: Encodable, Sendable {
    public let accountId: String; public let amountCents: Int; public let date: LedgerDate; public let origin: TransactionOrigin
    public var categoryId: String?; public var payeeName: String?; public var notes: String?
    public var occurredAt: Int?; public var cleared: Bool?; public var transferAccountId: String?
    public init(accountId: String, amountCents: Int, date: LedgerDate, origin: TransactionOrigin = .manual) {
        self.accountId = accountId; self.amountCents = amountCents; self.date = date; self.origin = origin
    }
}
public struct TransactionPatch: Encodable, Sendable {
    public var accountId: String?; public var amountCents: Int?; public var date: LedgerDate?; public var categoryId: String?
    public var payeeName: String?; public var notes: String?; public var cleared: Bool?
    public var bookingReference: String?; public var documentReference: String?; public var rewardPointsUsed: Int?
    public var clearCategory = false; public var clearNotes = false
    /// False keeps a category change from teaching a payee rule.
    public var learn: Bool?
    public var clearBookingReference = false; public var clearDocumentReference = false; public var clearRewardPointsUsed = false
    public init() {}
    private enum CodingKeys: String, CodingKey {
        case accountId, amountCents, date, categoryId, payeeName, notes, cleared
        case bookingReference, documentReference, rewardPointsUsed, learn
    }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(accountId, forKey: .accountId)
        try container.encodeIfPresent(amountCents, forKey: .amountCents)
        try container.encodeIfPresent(date, forKey: .date)
        if clearCategory { try container.encodeNil(forKey: .categoryId) }
        else { try container.encodeIfPresent(categoryId, forKey: .categoryId) }
        try container.encodeIfPresent(payeeName, forKey: .payeeName)
        if clearNotes { try container.encodeNil(forKey: .notes) }
        else { try container.encodeIfPresent(notes, forKey: .notes) }
        try container.encodeIfPresent(cleared, forKey: .cleared)
        if clearBookingReference { try container.encodeNil(forKey: .bookingReference) }
        else { try container.encodeIfPresent(bookingReference, forKey: .bookingReference) }
        if clearDocumentReference { try container.encodeNil(forKey: .documentReference) }
        else { try container.encodeIfPresent(documentReference, forKey: .documentReference) }
        if clearRewardPointsUsed { try container.encodeNil(forKey: .rewardPointsUsed) }
        else { try container.encodeIfPresent(rewardPointsUsed, forKey: .rewardPointsUsed) }
        try container.encodeIfPresent(learn, forKey: .learn)
    }
}
public struct NamedRow: Codable, Sendable { public let id: String; public let name: String; public init(id: String, name: String) { self.id = id; self.name = name } }
public struct QuickEntryRequest: Encodable, Sendable {
    public let text: String; public let today: LedgerDate; public let minorDigits: Int
    public var accounts: [NamedRow] = []; public var categories: [NamedRow] = []; public var payees: [QuickEntryPayee] = []
    public var imageBase64: String?; public var imageMimeType: String?
    public init(text: String, today: LedgerDate, minorDigits: Int) { self.text = text; self.today = today; self.minorDigits = minorDigits }
}
public enum VoiceNoteFormat: String, Codable, Sendable { case m4a, wav }
struct TranscribeBody: Encodable, Sendable { let audioBase64: String; let format: VoiceNoteFormat }
struct TranscribeResult: Decodable, Sendable { let transcript: String }
public struct QuickEntryPayee: Codable, Sendable {
    public let name: String; public let categoryId: String?
    public init(name: String, categoryId: String? = nil) { self.name = name; self.categoryId = categoryId }
}
public struct QuickEntryDraft: Codable, Sendable {
    public let amountCents: Int; public let isIncome: Bool; public let payeeName: String?
    public let accountHint: String?; public let accountId: String?; public let categoryHint: String?; public let categoryId: String?
    public let notes: String?; public let date: LedgerDate?; public let currency: String?; public let confidence: Double
    public let confidenceLevel: ConfidenceLevel?
}
public struct Flow: Codable, Sendable { public let grossCents: Int; public let refundsCents: Int; public let spendingCents: Int; public let incomeCents: Int }
public struct OverviewPeriod: Codable, Sendable { public let month: String?;
    public let startDate: LedgerDate; public let endDate: LedgerDate; public let today: LedgerDate?
    public let cycleEnd: LedgerDate?; public let salaryDay: Int?
    public let kind: String?; public let previousAsOf: LedgerDate?; public let nextAsOf: LedgerDate?
}
public struct CategoryAmount: Codable, Sendable { public let categoryId: String?; public let name: String; public let cents: Int }
public struct OverviewComparison: Codable, Sendable {
    public let available: Bool; public let currentSpendingCents: Int?; public let previousSpendingCents: Int?
    public let deltaCents: Int?; public let reason: String?
}
public struct Overview: Codable, Sendable { public let period: OverviewPeriod; public let currencyCode: String; public let flows: Flow; public let categories: [CategoryAmount]; public let otherCategoryCents: Int; public let recentActivity: [Transaction]; public let comparison: OverviewComparison }
public struct PeriodReport: Codable, Sendable {
    public let startDate: LedgerDate; public let endDate: LedgerDate; public let grossCents: Int; public let refundsCents: Int
    public let spendingCents: Int
    public let incomeCents: Int; public let netCents: Int; public let days: [ReportDay]; public let categories: [ReportCategory]; public let payees: [ReportPayee]
}
public struct ReportDay: Codable, Sendable { public let date: LedgerDate; public let spendingCents: Int; public let count: Int }
public struct ReportCategory: Codable, Sendable { public let categoryId: String?; public let name: String; public let spendingCents: Int; public let count: Int }
public struct ReportPayee: Codable, Sendable { public let payeeName: String?; public let spendingCents: Int; public let count: Int }
public struct HistoryMonth: Codable, Sendable { public let month: String; public let incomeCents: Int; public let refundsCents: Int; public let spendingCents: Int }
public enum ConfidenceLevel: String, Codable, Sendable {
    case high, medium, low
}

public struct DeletedTransaction: Codable, Sendable { public let deleted: Bool; public let id: String }
