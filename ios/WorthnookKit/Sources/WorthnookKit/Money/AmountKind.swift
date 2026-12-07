import Foundation

/// A row's financial role, read from its category group: a positive amount in a spending category is a refund, never income.
public enum AmountKind: Sendable {
    case expense, income, refund, neutral

    public init(row: Transaction, categories: [Category], groups: [CategoryGroup]) {
        guard !row.isTransfer,
              let category = categories.first(where: { $0.id == row.categoryId }),
              let group = groups.first(where: { $0.id == category.groupId }) else {
            self = .neutral
            return
        }
        self = group.isIncome ? .income : row.amountCents > 0 ? .refund : .expense
    }
}
