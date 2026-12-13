#if os(iOS)
import ActivityKit
import Foundation

public struct ShoppingActivity: ActivityAttributes {
    public let categoryId: String
    public let generation: UUID
    public let month: String

    public init(categoryId: String, generation: UUID, month: String) {
        self.categoryId = categoryId
        self.generation = generation
        self.month = month
    }

    public struct ContentState: Codable, Hashable {
        public let name: String
        public let available: String
        public let checked: Date

        public init(row: BudgetCategoryPlan, money: MoneyFormatter, checked: Date) {
            name = row.categoryName
            available = money.formatSigned(row.availableCents)
            self.checked = checked
        }
    }
}
#endif
