import Foundation

/// `GET /api/v1/bootstrap`: everything a launch paints, in one round trip, cached for the next cold start.
public struct Bootstrap: Codable, Sendable {
    public let settings: LedgerSettings
    public let owner: Owner?
    public let today: LedgerDate
    /// `YYYY-MM`.
    public let month: String
    public let period: BudgetPeriod
    /// Open accounts only, with live balances.
    public let accounts: [Account]
    public let categoryGroups: [CategoryGroup]
    /// Visible categories only.
    public let categories: [Category]
    public let budget: BudgetPlan
    public let bills: BillsSummary
    public let recentTransactions: [Transaction]

    public var money: MoneyFormatter { MoneyFormatter(currencyCode: settings.currencyCode, minorDigits: settings.minorDigits) }
    public var aiEnabled: Bool { settings.aiEnabled == true }
}
