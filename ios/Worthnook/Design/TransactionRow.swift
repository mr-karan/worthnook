import SwiftUI
import WorthnookKit

/// The ledger's one transaction row, on Activity and on Home.
struct TransactionRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(AppModel.self) private var app
    let row: WorthnookKit.Transaction
    let categories: [WorthnookKit.Category]
    let groups: [CategoryGroup]
    let accounts: [Account]
    /// Follows the category or "Transfer" in the subtitle: the account on Activity, the day on Home.
    let detail: String

    var body: some View {
        let name = Self.categoryName(row, in: categories)
        let title = Self.title(row, accounts: accounts)
        HStack(spacing: Theme.Spacing.cardInner) {
            if !typeSize.isAccessibilitySize { CategoryIcon(name: name).accessibilityHidden(true) }
            LedgerRow(title: title, subtitle: "\(name) · \(detail)", minor: row.amountCents,
                      symbol: CategoryIcon.symbol(for: name), showIcon: false,
                      amountKind: .init(row: row, categories: categories, groups: groups))
                .accessibilityLabel("\(title), \(name), \(app.money.formatSigned(row.amountCents))")
        }
    }

    /// A transfer leg has no payee; it names the other account instead.
    static func title(_ row: WorthnookKit.Transaction, accounts: [Account]) -> String {
        if let payee = row.payeeName, !payee.isEmpty { return payee }
        guard let other = row.transferAccountId else { return "No payee" }
        let name = accounts.first(where: { $0.id == other })?.name ?? "another account"
        return row.amountCents < 0 ? "Transfer to \(name)" : "Transfer from \(name)"
    }

    static func categoryName(_ row: WorthnookKit.Transaction, in categories: [WorthnookKit.Category]) -> String {
        if row.transferAccountId != nil && row.categoryId == nil { return "Transfer" }
        return categories.first(where: { $0.id == row.categoryId })?.name ?? "Uncategorised"
    }
}
