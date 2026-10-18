import Foundation

public enum AmountKind: Sendable {
    case expense, income, refund, neutral

    public init(row: Transaction, categories: [Category], groups: [CategoryGroup]) {
        guard row.transferAccountId == nil, row.origin != .reconcile,
              let category = categories.first(where: { $0.id == row.categoryId }),
              let group = groups.first(where: { $0.id == category.groupId }) else {
            self = .neutral
            return
        }
        self = group.isIncome ? .income : row.amountCents > 0 ? .refund : .expense
    }
}
