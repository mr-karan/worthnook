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

    /// Falls back to the cached body with its fetch time when the server is unreachable; an ended session never shows cached figures.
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

    /// Fresh from the server when it answers, else the app's cached launch payload with its fetch time.
    func bootstrap() async -> WidgetRead<Bootstrap> { await read(path: "bootstrap") { try await $0.bootstrap() } }
}

private func staleLabel(_ date: Date) -> String { "As of \(date.formatted(date: .omitted, time: .shortened))" }

private struct WidgetCallback<Entry: TimelineEntry>: @unchecked Sendable {
    let finish: (Timeline<Entry>) -> Void
}

private let refreshInterval: TimeInterval = 15 * 60

struct ReadyToAssignEntry: TimelineEntry {
    let date: Date
    let read: WidgetRead<Bootstrap>
}

struct ReadyToAssignProvider: TimelineProvider {
    func placeholder(in context: Context) -> ReadyToAssignEntry {
        ReadyToAssignEntry(date: .now, read: .preview)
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
        guard case .value(let reader, _) = current else { return ReadyToAssignEntry(date: now, read: current.signedOutOrUnavailable()) }
        let launch = await reader.bootstrap()
        guard reader.stillCurrent else { return ReadyToAssignEntry(date: now, read: .signedOut) }
        return ReadyToAssignEntry(date: now, read: launch)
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
                .containerBackground(for: .widget) { Tokens.panel }
        }
        .configurationDisplayName("Ready to Assign")
        .description("Money with no job yet, and the next bill due.")
        .supportedFamilies([.systemSmall, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}

private struct ReadyToAssignView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ReadyToAssignEntry

    var body: some View {
        if case .value(let launch, let fetchedAt) = entry.read {
            content(launch, fetchedAt: fetchedAt)
        } else {
            EmptyWidget(family: family, title: "Ready to Assign", label: entry.read.emptyLabel)
        }
    }

    private func nextBill(_ launch: Bootstrap) -> String? {
        guard let due = launch.bills.dueSoon.first ?? launch.bills.upcoming.first else { return nil }
        return "\(due.bill.name) \(launch.money.formatCompact(due.amountCents)) · \(PlanWording.shortDate(due.dueDate))"
    }

    @ViewBuilder
    private func content(_ launch: Bootstrap, fetchedAt: Date?) -> some View {
        let money = launch.money
        let ready = launch.budget.readyToAssign
        let next = nextBill(launch)
        switch family {
        case .accessoryInline:
            Text("\(money.formatCompact(ready)) to assign")
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 0) {
                    Text(money.formatCompact(ready)).font(DesignTypography.secondaryFigure).minimumScaleFactor(0.5).lineLimit(1)
                    Text("assign").font(DesignTypography.eyebrow).textCase(.uppercase).minimumScaleFactor(0.6).lineLimit(1)
                }
                .padding(4)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Ready to assign, \(money.format(ready))")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 0) {
                Text("Ready to Assign").font(DesignTypography.eyebrow).textCase(.uppercase).widgetAccentable()
                Text(money.format(ready)).font(DesignTypography.heroFigure).monospacedDigit().minimumScaleFactor(0.6).lineLimit(1)
                Text(fetchedAt.map(staleLabel) ?? next.map { "Next: \($0)" } ?? "No bills due").font(DesignTypography.helper).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        default:
            VStack(alignment: .leading, spacing: 2) {
                Text("Ready to Assign").font(DesignTypography.eyebrow).textCase(.uppercase).foregroundStyle(Tokens.panelMuted)
                Text(money.format(ready))
                    .font(DesignTypography.heroFigure).monospacedDigit()
                    .foregroundStyle(ready < 0 ? Tokens.destructive : Tokens.panelForeground)
                    .minimumScaleFactor(0.5).lineLimit(1)
                Text(fetchedAt.map(staleLabel) ?? BudgetMonth.title(launch.month))
                    .font(DesignTypography.helper).foregroundStyle(Tokens.panelMuted).lineLimit(1)
                Spacer(minLength: 6)
                Text("Next bill").font(DesignTypography.eyebrow).textCase(.uppercase).foregroundStyle(Tokens.panelMuted)
                Text(next ?? "Nothing due").font(DesignTypography.helper).foregroundStyle(Tokens.panelForeground).lineLimit(2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .accessibilityElement(children: .combine)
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
        let launch = await reader.bootstrap()
        guard reader.stillCurrent else { return CategoryLeftEntry(date: now, read: .signedOut) }
        guard case .value(let value, let fetchedAt) = launch else {
            return CategoryLeftEntry(date: now, read: launch.signedOutOrUnavailable())
        }
        let money = value.money
        guard let row = value.budget.category(category.id) else {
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
            content(row, money: money, note: PlanWording(money: money).categoryNote(row), fetchedAt: fetchedAt)
        case .value(.unconfigured, _):
            EmptyWidget(family: family, title: "Category", label: "Choose a category")
        case .value(.missing(let name), _):
            EmptyWidget(family: family, title: name, label: "Not in this month's plan")
        case .preview, .signedOut, .unavailable:
            EmptyWidget(family: family, title: "Category", label: entry.read.emptyLabel)
        }
    }

    @ViewBuilder
    private func content(_ row: BudgetCategoryPlan, money: MoneyFormatter, note: String?, fetchedAt: Date?) -> some View {
        let available = row.availableCents
        let left = available < 0 ? "\(money.format(-available)) over" : "\(money.format(available)) left"
        switch family {
        case .accessoryInline:
            Text("\(row.categoryName): \(available < 0 ? "\(money.formatCompact(-available)) over" : "\(money.formatCompact(available)) left")")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 0) {
                Text(row.categoryName).font(DesignTypography.eyebrow).textCase(.uppercase).widgetAccentable()
                    .lineLimit(1)
                Text(left)
                    .font(DesignTypography.heroFigure).monospacedDigit()
                    .minimumScaleFactor(0.6).lineLimit(1)
                if let line = fetchedAt.map(staleLabel) ?? note {
                    Text(line).font(DesignTypography.helper).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        default:
            VStack(alignment: .leading, spacing: 2) {
                Eyebrow(row.categoryName)
                Text(money.format(abs(available)))
                    .font(DesignTypography.heroFigure).monospacedDigit()
                    .foregroundStyle(tint(row))
                    .minimumScaleFactor(0.5).lineLimit(1)
                    .contentTransition(.numericText())
                Text(available < 0 ? ((row.status == .overspentCard) ? "over, on a card" : "over") : "left")
                    .font(DesignTypography.heroCaption).foregroundStyle(Tokens.foreground)
                if let line = fetchedAt.map(staleLabel) ?? note {
                    Text(line).font(DesignTypography.helper).foregroundStyle(Tokens.mutedForeground).lineLimit(2)
                }
                Spacer(minLength: 6)
                VStack(spacing: 3) {
                    StatRow(label: "Assigned", value: money.formatCompact(row.assignedCents))
                    StatRow(label: "Spent", value: money.formatCompact(row.spendingCents))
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
