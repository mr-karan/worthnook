import Foundation

// Every figure and state is the server's (`server/src/bills/summary.ts`); the phone only carries them.

public enum BillCadence: String, Codable, Sendable, CaseIterable, Identifiable, Hashable {
    case weekly, monthly, quarterly, yearly
    public var id: String { rawValue }
    public var label: String {
        switch self {
        case .weekly: "Weekly"
        case .monthly: "Monthly"
        case .quarterly: "Every 3 months"
        case .yearly: "Yearly"
        }
    }
}

public struct Bill: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let payeeName: String?
    public let accountId: String
    public let categoryId: String?
    /// Signed like a transaction: a bill you pay is negative.
    public let amountCents: Int
    public let cadence: BillCadence
    public let nextDueDate: LedgerDate
    public let anchorDay: Int?
    public let autopay: Bool
    public let remindDaysBefore: Int
    public let active: Bool
    public let notes: String?
    public let createdAt: Int
    public let updatedAt: Int
    public let accountName: String
    public let categoryName: String?
}

public enum DueStatus: String, Codable, Sendable, Hashable { case overdue, dueSoon = "due_soon", upcoming }

public struct PaymentOption: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let date: LedgerDate
    public let amountCents: Int
}

/// One unpaid occurrence; `amountCents` here is a non-negative magnitude.
public struct DueBill: Codable, Sendable, Identifiable, Hashable {
    public let bill: Bill
    public let dueDate: LedgerDate
    /// Negative when overdue.
    public let daysUntilDue: Int
    public let status: DueStatus
    public let canMarkPaid: Bool
    public let paymentOptions: [PaymentOption]?
    public let amountCents: Int
    public let envelopeAvailableCents: Int?
    public let categoryName: String?
    public let accountName: String
    /// The envelope still holds this occurrence after earlier-due bills in it took their share.
    public let covered: Bool
    public let shortCents: Int
    public var id: String { "\(bill.id):\(dueDate.rawValue)" }
}

public struct PaidBill: Codable, Sendable, Identifiable, Hashable {
    public enum Match: String, Codable, Sendable { case linked, payee }
    public let bill: Bill
    public let transactionId: String
    public let paidDate: LedgerDate
    public let paidAmountCents: Int
    public let matchedBy: Match
    public let accountName: String
    public let categoryName: String?
    public var id: String { transactionId }
}

public struct BillReminder: Codable, Sendable, Identifiable, Hashable {
    public enum Kind: String, Codable, Sendable { case bill, card }
    /// Stable per occurrence, so a scheduler replaces its notification in place.
    public let id: String
    public let kind: Kind
    public let sourceId: String
    public let title: String
    public let dueDate: LedgerDate
    public let remindDate: LedgerDate
    public let amountCents: Int
    public let covered: Bool
    public let shortCents: Int
    public let categoryName: String?
}

public struct BillsTotals: Codable, Sendable, Hashable {
    public let committedCents: Int
    public let unpaidCents: Int
    public let paidCents: Int
    public let overdueCents: Int
    public let dueSoonCents: Int
    public let upcomingCents: Int
}

public struct BillsSummary: Codable, Sendable, Hashable {
    public struct Period: Codable, Sendable, Hashable { public let startDate: LedgerDate; public let endDate: LedgerDate }
    public let month: String
    public let today: LedgerDate
    public let period: Period
    public let totals: BillsTotals
    /// Overdue, then due within a week, soonest first.
    public let dueSoon: [DueBill]
    public let upcoming: [DueBill]
    public let paidThisMonth: [PaidBill]
    public let otherBills: [Bill]
    /// Bills and card payments due within 30 days, whatever the month.
    public let reminders: [BillReminder]
}

/// One shape for create and full edit; nullable fields always travel so an edit can clear them.
public struct BillDraft: Encodable, Sendable {
    public var name: String
    public var payeeName: String?
    public var accountId: String
    public var categoryId: String?
    /// Signed: negative for a bill you pay.
    public var amountCents: Int
    public var cadence: BillCadence
    public var nextDueDate: LedgerDate
    public var autopay: Bool
    public var remindDaysBefore: Int
    public var active: Bool
    public var notes: String?

    public init(name: String, payeeName: String? = nil, accountId: String, categoryId: String? = nil, amountCents: Int,
                cadence: BillCadence = .monthly, nextDueDate: LedgerDate, autopay: Bool = false, remindDaysBefore: Int = 2,
                active: Bool = true, notes: String? = nil) {
        self.name = name; self.payeeName = payeeName; self.accountId = accountId; self.categoryId = categoryId
        self.amountCents = amountCents; self.cadence = cadence; self.nextDueDate = nextDueDate; self.autopay = autopay
        self.remindDaysBefore = remindDaysBefore; self.active = active; self.notes = notes
    }

    public init(_ bill: Bill) {
        self.init(name: bill.name, payeeName: bill.payeeName, accountId: bill.accountId, categoryId: bill.categoryId,
                  amountCents: bill.amountCents, cadence: bill.cadence, nextDueDate: bill.nextDueDate, autopay: bill.autopay,
                  remindDaysBefore: bill.remindDaysBefore, active: bill.active, notes: bill.notes)
    }

    private enum CodingKeys: String, CodingKey {
        case name, payeeName, accountId, categoryId, amountCents, cadence, nextDueDate, autopay, remindDaysBefore, active, notes
    }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(name, forKey: .name)
        try container.encodeNullable(payeeName, forKey: .payeeName)
        try container.encode(accountId, forKey: .accountId)
        try container.encodeNullable(categoryId, forKey: .categoryId)
        try container.encode(amountCents, forKey: .amountCents)
        try container.encode(cadence, forKey: .cadence)
        try container.encode(nextDueDate, forKey: .nextDueDate)
        try container.encode(autopay, forKey: .autopay)
        try container.encode(remindDaysBefore, forKey: .remindDaysBefore)
        try container.encode(active, forKey: .active)
        try container.encodeNullable(notes, forKey: .notes)
    }
}

/// `id` is the retry key: resending it returns the payment it already booked instead of a second one.
struct MarkPaidBody: Encodable, Sendable { let id: String; let dueDate: LedgerDate; let date: LedgerDate? }

public struct MarkPaidResult: Codable, Sendable { public let bill: Bill; public let transaction: Transaction }

struct BillEnvelope: Codable, Sendable { let bill: Bill }
struct BillsEnvelope: Codable, Sendable { let bills: [Bill] }
