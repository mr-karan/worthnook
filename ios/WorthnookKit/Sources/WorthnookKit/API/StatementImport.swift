import Foundation

public struct StatementFile: Sendable, Equatable {
    public static let maxBytes = 10 * 1024 * 1024
    public static let extensions: Set<String> = ["pdf", "csv", "xlsx"]

    public let name: String
    public let data: Data

    public init(name: String, data: Data) {
        self.name = name
        self.data = data
    }

    public static func isSupported(name: String) -> Bool {
        extensions.contains((name as NSString).pathExtension.lowercased())
    }

    var mimeType: String {
        switch (name as NSString).pathExtension.lowercased() {
        case "pdf": "application/pdf"
        case "csv": "text/csv"
        case "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        default: "application/octet-stream"
        }
    }
}

public struct StatementLine: Codable, Sendable, Equatable {
    public let lineId: String
    public let importedId: String
    public let date: LedgerDate
    public let amountCents: Int
    public let payee: String?
    public let notes: String?

    private enum CodingKeys: String, CodingKey { case lineId, importedId, date, amountCents, payee, notes }

    /// `payee` and `notes` are required and nullable on the server, so a nil is sent as `null`.
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(lineId, forKey: .lineId)
        try container.encode(importedId, forKey: .importedId)
        try container.encode(date, forKey: .date)
        try container.encode(amountCents, forKey: .amountCents)
        try container.encode(payee, forKey: .payee)
        try container.encode(notes, forKey: .notes)
    }
}

/// The server's verdict on a read row. Only `new` and `cardPayment` can be booked.
public enum StatementRowStatus: String, Decodable, Sendable, Equatable {
    case new
    case cardPayment = "card_payment"
    case recorded
    case possibleDuplicate = "possible_duplicate"
}

public struct StatementReviewRow: Decodable, Sendable, Equatable, Identifiable {
    public var id: String { line.lineId }
    public var lineId: String { line.lineId }
    public let status: StatementRowStatus
    public let line: StatementLine
    public let source: Int
    public let description: String
    public let balanceCents: Int?
    public let reference: String?
    /// False when no extracted text confirms the row: a person checks it first.
    public let verified: Bool
    public let categoryId: String?
    public let transactionIds: [String]
    public let bookable: Bool
    public let selectedByDefault: Bool

    public var payee: String { line.payee ?? description }
}

public struct StatementRefusedRow: Decodable, Sendable, Equatable {
    public let source: Int
    public let description: String
    public let reason: String
    public let refusal: String
}

public enum StatementRow: Decodable, Sendable, Equatable {
    case read(StatementReviewRow)
    case refused(StatementRefusedRow)

    private enum CodingKeys: String, CodingKey { case status }

    public init(from decoder: Decoder) throws {
        let status = try decoder.container(keyedBy: CodingKeys.self).decode(String.self, forKey: .status)
        self = status == "refused" ? .refused(try StatementRefusedRow(from: decoder)) : .read(try StatementReviewRow(from: decoder))
    }
}

public struct StatementUpload: Decodable, Sendable, Equatable {
    public enum Source: String, Codable, Sendable { case text, images }
    public struct BalanceCheck: Codable, Sendable, Equatable {
        public enum Status: String, Codable, Sendable { case agrees, differs, unknown }
        public let openingBalanceCents: Int?
        public let closingBalanceCents: Int?
        public let netCents: Int
        public let status: Status
        public let differenceCents: Int
    }

    public let accountId: String
    public let currency: String
    public let source: Source
    public let rows: [StatementRow]
    public let balanceCheck: BalanceCheck

    public var readRows: [StatementReviewRow] {
        rows.compactMap { if case .read(let row) = $0 { row } else { nil } }
    }

    public var refusedRows: [StatementRefusedRow] {
        rows.compactMap { if case .refused(let row) = $0 { row } else { nil } }
    }
}

public struct StatementConfirmation: Decodable, Sendable, Equatable {
    public let created: Int
    public let enriched: Int
    public let skipped: Int
    public let createdIds: [String]
}

/// A line sent to `/import/confirm`. A selected new row carries the category the person saw;
/// `.uncategorised` books it with no category. Every other line goes back exactly as the server read it.
public struct StatementConfirmLine: Encodable, Sendable, Equatable {
    public enum Category: Sendable, Equatable { case uncategorised, id(String) }
    public let line: StatementLine
    public let category: Category?

    public init(line: StatementLine, category: Category? = nil) {
        self.line = line
        self.category = category
    }

    private enum CodingKeys: String, CodingKey { case categoryId }

    public func encode(to encoder: Encoder) throws {
        try line.encode(to: encoder)
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch category {
        case nil: break
        case .uncategorised?: try container.encodeNil(forKey: .categoryId)
        case .id(let id)?: try container.encode(id, forKey: .categoryId)
        }
    }
}

struct StatementConfirmBody: Encodable, Sendable {
    let accountId: String
    let lines: [StatementConfirmLine]
    let selectedMissingLineIds: [String]
}
