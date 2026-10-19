import AppIntents
import SwiftUI
import WidgetKit
import WorthnookKit

private let planURL = URL(string: "worthnook://plan")!

enum WidgetRead<Value: Sendable>: Sendable {
    case preview
    case signedOut, unavailable
    case value(Value, fetchedAt: Date?)

    var emptyLabel: String {
        switch self {
        case .preview: ""
        case .signedOut: "Logged out"
        case .unavailable, .value: "Unavailable"
        }
    }
}

struct WidgetReader: Sendable {
    let group: AppGroup
    let session: Session
    let client: APIClient

    static func current() -> WidgetRead<WidgetReader> {
        guard let group = try? AppGroup() else { return .unavailable }
        do {
            guard let session = try group.sessions.current() else { return .signedOut }
            return .value(WidgetReader(group: group, session: session, client: APIClient(session: session, group: group)), fetchedAt: nil)
        } catch { return .unavailable }
    }

    /// A fresh read, or the cached body with its fetch time when the server is
    /// unreachable. An ended session never shows cached figures.
    func read<T: Decodable & Sendable>(path: String, _ fetch: @Sendable (APIClient) async throws -> T) async -> WidgetRead<T> {
        do { return .value(try await fetch(client), fetchedAt: nil) }
        catch {
            switch error as? APIError {
            case .signedOut: return .signedOut
            case .storageUnavailable: return .unavailable
            default:
                guard let cached = await client.cached(T.self, path: path) else { return .unavailable }
                return .value(cached.value, fetchedAt: cached.fetchedAt)
            }
        }
    }

    var stillCurrent: Bool { (try? group.sessions.current()) == session }

    func money() async -> MoneyFormatter? {
        guard case .value(let users, _) = await read(path: "users", { try await $0.users() }) else { return nil }
        return MoneyFormatter(currencyCode: users.currencyCode, minorDigits: users.minorDigits)
    }
}

private struct WidgetCallback<Entry: TimelineEntry>: @unchecked Sendable {
    let finish: (Timeline<Entry>) -> Void
}

private let refreshInterval: TimeInterval = 15 * 60

struct ReadyToAssignEntry: TimelineEntry {
    let date: Date
    let read: WidgetRead<Standing>
    let money: MoneyFormatter?
}

struct ReadyToAssignProvider: TimelineProvider {
    func placeholder(in context: Context) -> ReadyToAssignEntry {
        ReadyToAssignEntry(date: .now, read: .preview, money: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (ReadyToAssignEntry) -> Void) {
        if context.isPreview { completion(placeholder(in: context)) }
        else { getTimeline(in: context) { completion($0.entries[0]) } }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ReadyToAssignEntry>) -> Void) {
        let callback = WidgetCallback(finish: completion)
        Task {
            let entry = await Self.fetch()
            callback.finish(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(refreshInterval))))
        }
    }

    private static func fetch() async -> ReadyToAssignEntry {
        let now = Date()
        let current = WidgetReader.current()
        guard case .value(let reader, _) = current else {
            return ReadyToAssignEntry(date: now, read: current.signedOutOrUnavailable(), money: nil)
        }
        let standing = await reader.read(path: "standing") { try await $0.standing() }
        let money = await reader.money()
        guard reader.stillCurrent else { return ReadyToAssignEntry(date: now, read: .signedOut, money: nil) }
        return ReadyToAssignEntry(date: now, read: standing, money: money)
    }
}

extension WidgetRead {
    func signedOutOrUnavailable<Other>() -> WidgetRead<Other> {
        switch self {
        case .preview: .preview
        case .signedOut: .signedOut
        case .unavailable, .value: .unavailable
        }
    }
}

struct ReadyToAssignWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "WorthnookReadyToAssign", provider: ReadyToAssignProvider()) { entry in
            ReadyToAssignView(entry: entry)
                .widgetURL(planURL)
                .containerBackground(for: .widget) { Tokens.card }
        }
        .configurationDisplayName("Ready to Assign")
        .description("Money waiting for a job, and what needs you.")
        .supportedFamilies([.systemSmall, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}

private struct ReadyToAssignView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ReadyToAssignEntry

    var body: some View {
        if case .value(let standing, let fetchedAt) = entry.read, let money = entry.money {
            content(standing, fetchedAt: fetchedAt, money: money)
        } else {
            EmptyWidget(family: family, title: "Ready to Assign", label: entry.read.emptyLabel)
        }
    }

    @ViewBuilder
    private func content(_ standing: Standing, fetchedAt: Date?, money: MoneyFormatter) -> some View {
        let rta = standing.readyToAssign
        let label = GlanceWording.readyToAssignLabel(rta.state)
        let needsYou = GlanceWording.needsYou(standing.actions)
        switch family {
        case .accessoryInline:
            Text([money.formatCompact(rta.cents), needsYou].compactMap { $0 }.joined(separator: " · "))
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Text(money.formatCompact(rta.cents))
                        .font(DesignTypography.secondaryFigure)
                        .minimumScaleFactor(0.5)
                        .lineLimit(1)
                    Text(standing.actions.overspent.cents > 0 ? "overspent" : "assign")
                        .font(DesignTypography.eyebrow).textCase(.uppercase)
                        .minimumScaleFactor(0.6).lineLimit(1)
                }
                .padding(4)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([label, money.format(rta.cents), needsYou].compactMap { $0 }.joined(separator: ", "))
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 0) {
                Text(label).font(DesignTypography.eyebrow).textCase(.uppercase).widgetAccentable()
                Text(money.format(rta.cents))
                    .font(DesignTypography.heroFigure).monospacedDigit()
                    .minimumScaleFactor(0.6).lineLimit(1)
                Text(fetchedAt.map(GlanceWording.staleLabel) ?? needsYou ?? "Nothing needs you")
                    .font(DesignTypography.helper).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        default:
            VStack(alignment: .leading, spacing: 2) {
                Eyebrow(label)
                Text(money.format(rta.cents))
                    .font(DesignTypography.heroFigure).monospacedDigit()
                    .foregroundStyle(tint(rta.state))
                    .minimumScaleFactor(0.5).lineLimit(1)
                    .contentTransition(.numericText())
                if let fetchedAt {
                    Text(GlanceWording.staleLabel(fetchedAt)).font(DesignTypography.helper)
                        .foregroundStyle(Tokens.mutedForeground).lineLimit(2)
                }
                Spacer(minLength: 6)
                stats(standing.actions, money: money)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .accessibilityElement(children: .combine)
        }
    }

    private func stats(_ actions: Standing.Actions, money: MoneyFormatter) -> some View {
        let bills = actions.cardBills
        let short = bills.filter { $0.state == .short || $0.state == .overdue }.count
        return VStack(spacing: 3) {
            StatRow(label: "Overspent", value: money.formatCompact(actions.overspent.cents),
                    tint: actions.overspent.cents > 0 ? Tokens.destructive : Tokens.foreground)
            StatRow(label: "Card bills", value: short > 0 ? "\(short) short" : "\(bills.count) due",
                    tint: short > 0 ? Tokens.warning : Tokens.foreground)
        }
    }

    private func tint(_ state: Standing.ReadyToAssign.State) -> Color {
        switch state {
        case .unassigned: Tokens.positive
        case .assigned: Tokens.foreground
        case .overAssigned: Tokens.destructive
        }
    }
}

struct CategoryLeftConfiguration: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Category"
    static let description = IntentDescription("What one category has left this month.")

    @Parameter(title: "Category") var category: CategoryEntity?

    init() {}
}

struct CategoryLeftEntry: TimelineEntry {
    enum Content {
        case unconfigured
        case missing(name: String)
        case row(BudgetCategoryPlan, money: MoneyFormatter)
    }
    let date: Date
    let read: WidgetRead<Content>
}

struct CategoryLeftProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> CategoryLeftEntry {
        CategoryLeftEntry(date: .now, read: .preview)
    }

    func snapshot(for configuration: CategoryLeftConfiguration, in context: Context) async -> CategoryLeftEntry {
        context.isPreview ? placeholder(in: context) : await Self.fetch(configuration.category)
    }

    func timeline(for configuration: CategoryLeftConfiguration, in context: Context) async -> Timeline<CategoryLeftEntry> {
        Timeline(entries: [await Self.fetch(configuration.category)], policy: .after(Date().addingTimeInterval(refreshInterval)))
    }

    private static func fetch(_ category: CategoryEntity?) async -> CategoryLeftEntry {
        let now = Date()
        guard let category else { return CategoryLeftEntry(date: now, read: .value(.unconfigured, fetchedAt: nil)) }
        let current = WidgetReader.current()
        guard case .value(let reader, _) = current else {
            return CategoryLeftEntry(date: now, read: current.signedOutOrUnavailable())
        }
        let plan = await reader.read(path: "budget/plan") { try await $0.budgetPlan() }
        let money = await reader.money()
        guard reader.stillCurrent else { return CategoryLeftEntry(date: now, read: .signedOut) }
        guard case .value(let value, let fetchedAt) = plan, let money else {
            return CategoryLeftEntry(date: now, read: plan.signedOutOrUnavailable())
        }
        guard let row = value.category(category.id) else {
            return CategoryLeftEntry(date: now, read: .value(.missing(name: category.name), fetchedAt: fetchedAt))
        }
        return CategoryLeftEntry(date: now, read: .value(.row(row, money: money), fetchedAt: fetchedAt))
    }
}

struct CategoryLeftWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "WorthnookCategoryLeft", intent: CategoryLeftConfiguration.self, provider: CategoryLeftProvider()) { entry in
            CategoryLeftView(entry: entry)
                .widgetURL(entry.url)
                .containerBackground(for: .widget) { Tokens.card }
        }
        .configurationDisplayName("Category Left")
        .description("What one category has left this month.")
        .supportedFamilies([.systemSmall, .accessoryRectangular, .accessoryInline])
    }
}

private extension CategoryLeftEntry {
    var url: URL {
        guard case .value(.row(let row, _), _) = read,
              let url = URL(string: "worthnook://plan?category=\(row.categoryId)") else { return planURL }
        return url
    }
}

private struct CategoryLeftView: View {
    @Environment(\.widgetFamily) private var family
    let entry: CategoryLeftEntry

    var body: some View {
        switch entry.read {
        case .value(.row(let row, let money), let fetchedAt):
            content(row, wording: GlanceWording(money: money), note: PlanWording(money: money).categoryNote(row), fetchedAt: fetchedAt)
        case .value(.unconfigured, _):
            EmptyWidget(family: family, title: "Category", label: "Choose a category")
        case .value(.missing(let name), _):
            EmptyWidget(family: family, title: name, label: "Not in this month's plan")
        case .preview, .signedOut, .unavailable:
            EmptyWidget(family: family, title: "Category", label: entry.read.emptyLabel)
        }
    }

    @ViewBuilder
    private func content(_ row: BudgetCategoryPlan, wording: GlanceWording, note: String?, fetchedAt: Date?) -> some View {
        let available = row.availableCents
        switch family {
        case .accessoryInline:
            Text("\(row.categoryName): \(wording.left(row, compact: true))")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 0) {
                Text(row.categoryName).font(DesignTypography.eyebrow).textCase(.uppercase).widgetAccentable()
                    .lineLimit(1)
                Text(wording.left(row))
                    .font(DesignTypography.heroFigure).monospacedDigit()
                    .minimumScaleFactor(0.6).lineLimit(1)
                if let line = fetchedAt.map(GlanceWording.staleLabel) ?? note {
                    Text(line).font(DesignTypography.helper).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        default:
            VStack(alignment: .leading, spacing: 2) {
                Eyebrow(row.categoryName)
                Text(wording.money.format(abs(available)))
                    .font(DesignTypography.heroFigure).monospacedDigit()
                    .foregroundStyle(tint(row))
                    .minimumScaleFactor(0.5).lineLimit(1)
                    .contentTransition(.numericText())
                Text(available < 0 ? ((row.status == .overspentCard) ? "over, on a card" : "over") : "left")
                    .font(DesignTypography.heroCaption).foregroundStyle(Tokens.foreground)
                if let line = fetchedAt.map(GlanceWording.staleLabel) ?? note {
                    Text(line).font(DesignTypography.helper).foregroundStyle(Tokens.mutedForeground).lineLimit(2)
                }
                Spacer(minLength: 6)
                VStack(spacing: 3) {
                    StatRow(label: "Assigned", value: wording.money.formatCompact(row.assignedCents))
                    StatRow(label: "Spent", value: wording.money.formatCompact(row.spendingCents))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .accessibilityElement(children: .combine)
        }
    }

    private func tint(_ row: BudgetCategoryPlan) -> Color {
        if row.availableCents < 0 { return (row.status == .overspentCard) ? Tokens.warning : Tokens.destructive }
        return row.availableCents == 0 ? Tokens.mutedForeground : Tokens.foreground
    }
}

private struct Eyebrow: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).font(DesignTypography.eyebrow).textCase(.uppercase)
            .foregroundStyle(Tokens.mutedForeground).lineLimit(2)
    }
}

private struct StatRow: View {
    let label: String
    let value: String
    var tint: Color = Tokens.foreground

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(Tokens.mutedForeground)
            Spacer(minLength: 4)
            Text(value).monospacedDigit().foregroundStyle(tint)
        }
        .font(DesignTypography.helper)
        .lineLimit(1)
    }
}

private struct EmptyWidget: View {
    let family: WidgetFamily
    let title: String
    let label: String

    var body: some View {
        switch family {
        case .accessoryInline: Text("\(title): \(label)")
        case .accessoryCircular:
            ZStack { AccessoryWidgetBackground(); Text("–").font(DesignTypography.secondaryFigure) }
                .accessibilityLabel("\(title): \(label)")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(DesignTypography.eyebrow).textCase(.uppercase)
                Text(label).font(DesignTypography.helper)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        default:
            VStack(alignment: .leading, spacing: 2) {
                Eyebrow(title)
                Text("–").font(DesignTypography.heroFigure).foregroundStyle(Tokens.mutedForeground)
                if !label.isEmpty {
                    Text(label).font(DesignTypography.helper).foregroundStyle(Tokens.mutedForeground)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}
