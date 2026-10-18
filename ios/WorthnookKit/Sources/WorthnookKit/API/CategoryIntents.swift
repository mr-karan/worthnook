#if canImport(AppIntents)
import AppIntents
import Foundation

/// A plan category, for Siri, Shortcuts, widgets and Spotlight. It carries the
/// name only; every figure is read from `/budget/plan` when it is asked for.
public struct CategoryEntity: AppEntity, IndexedEntity, Hashable {
    public static var typeDisplayRepresentation: TypeDisplayRepresentation { "Category" }
    public static var defaultQuery: CategoryEntityQuery { CategoryEntityQuery() }

    public let id: String
    public let name: String
    public let groupName: String

    public init(id: String, name: String, groupName: String) {
        self.id = id
        self.name = name
        self.groupName = groupName
    }

    public var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)", subtitle: "\(groupName)")
    }

    public static func all(in plan: BudgetPlan) -> [CategoryEntity] {
        plan.groups.flatMap { group in
            group.categories.map { CategoryEntity(id: $0.categoryId, name: $0.categoryName, groupName: group.groupName) }
        }
    }

    /// The household month's categories. Names may come from the cache when
    /// the server is unreachable; figures never do.
    static func current() async throws -> [CategoryEntity] {
        let client = try signedInClient()
        do { return all(in: try await client.budgetPlan()) }
        catch {
            switch error as? APIError {
            case .signedOut, .storageUnavailable: throw error
            default:
                guard let cached = await client.cached(BudgetPlan.self, path: "budget/plan") else { throw error }
                return all(in: cached.value)
            }
        }
    }
}

public struct CategoryEntityQuery: EntityStringQuery {
    public init() {}

    public func entities(for identifiers: [String]) async throws -> [CategoryEntity] {
        let all = try await CategoryEntity.current()
        return identifiers.compactMap { id in all.first { $0.id == id } }
    }

    public func entities(matching string: String) async throws -> [CategoryEntity] {
        try await CategoryEntity.current().filter { $0.name.localizedStandardContains(string) }
    }

    public func suggestedEntities() async throws -> [CategoryEntity] {
        try await CategoryEntity.current()
    }
}

public struct CategoryLeftIntent: AppIntent {
    public static let title: LocalizedStringResource = "How Much Is Left"
    public static let description = IntentDescription("Say what a category has left this month in the household plan.")

    @Parameter(title: "Category") public var category: CategoryEntity

    public static var parameterSummary: some ParameterSummary {
        Summary("How much is left for \(\.$category)")
    }

    public init() {}

    public func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let client = try signedInClient()
        async let plan = client.budgetPlan()
        async let users = client.users()
        let (current, household) = try await (plan, users)
        let wording = GlanceWording(money: MoneyFormatter(currencyCode: household.currencyCode, minorDigits: household.minorDigits))
        guard let row = current.category(category.id) else {
            return .result(value: "", dialog: "\(GlanceWording.notInPlan(category.name))")
        }
        return .result(value: wording.left(row), dialog: "\(wording.leftSentence(row))")
    }
}

public struct OpenCategoryIntent: OpenIntent {
    public static let title: LocalizedStringResource = "Open Category"
    public static let description = IntentDescription("Open a category in Plan.")
    public static let openAppWhenRun = true

    @Parameter(title: "Category") public var target: CategoryEntity

    public init() {}

    public func perform() async throws -> some IntentResult {
        UserDefaults(suiteName: AppGroup.identifier)?.set(target.id, forKey: "intentPlanCategory")
        await MainActor.run {
            NotificationCenter.default.post(name: Notification.Name("worthnook.intent.plan"), object: nil)
        }
        return .result()
    }
}
#endif
