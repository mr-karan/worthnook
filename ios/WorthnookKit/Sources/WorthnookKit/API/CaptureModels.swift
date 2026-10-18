import Foundation

/// Where a bank message stands. The server books what it can read; the rest waits for a person.
public enum CaptureStatus: String, Codable, Sendable {
    /// Not read yet: AI is off or the model was unreachable.
    case pending
    /// Read but not booked; `parseError` says why.
    case unreadable
    /// A stored row already held it.
    case linked
    /// It booked a row.
    case confirmed

    /// The message is not in the ledger, so a person adds it or says it is not spending.
    public var couldNotBook: Bool { self == .pending || self == .unreadable }
}

public struct Capture: Codable, Sendable, Identifiable {
    public let id: String; public let sender: String; public let body: String; public let receivedAt: Int
    public let capturedBy: String?; public let sourceRef: String; public let status: CaptureStatus
    public let parseHint: String?; public let draft: CaptureDraft?; public let parseError: String?
    public let transactionId: String?; public let createdAt: Int; public let updatedAt: Int
}
public struct CaptureDraft: Codable, Sendable {
    public let amountCents: Int?; public let isIncome: Bool?; public let payee: String?; public let payeeName: String?
    public let accountId: String?; public let categoryId: String?; public let date: LedgerDate?
    public let confidence: Double?; public let confidenceLevel: ConfidenceLevel?
}
public struct CaptureEnvelope: Codable, Sendable { public let capture: Capture }
public struct CapturePage: Codable, Sendable { public let captures: [Capture]; public let nextCursor: String? }
public struct CaptureConfirmation: Codable, Sendable { public let capture: Capture; public let transaction: Transaction }
public struct CaptureDelete: Codable, Sendable { public let deleted: Bool; public let id: String }
public struct IngestCapture: Codable, Sendable { public let capture: Capture?; public let status: String?; public let ignored: Bool? }
public struct CaptureConfirmInput: Encodable, Sendable {
    public let accountId: String; public let amountCents: Int; public let date: LedgerDate
    public var payeeName: String?; public var categoryId: String?; public var notes: String?
    public init(accountId: String, amountCents: Int, date: LedgerDate) { self.accountId = accountId; self.amountCents = amountCents; self.date = date }
}
