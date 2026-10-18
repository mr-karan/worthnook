import Charts
import SwiftUI
import WorthnookKit

struct OverviewScreen: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @Namespace private var categoryTransition
    @State private var showingSettings = false
    @State private var asOf: LedgerDate?
    @State private var overviewState: LoadState<Overview> = .loading
    @State private var reportState: LoadState<PeriodReport> = .loading
    @State private var previousState: LoadState<PeriodReport> = .loading
    @State private var historyState: LoadState<[HistoryMonth]> = .loading
    private var overview: Overview? { overviewState.value }
    private var report: PeriodReport? { reportState.value }
    private var previousReport: PeriodReport? { previousState.value }
    private var history: [HistoryMonth]? { historyState.value }
    private var error: String? { overviewState.failure.map(AppModel.message) }
    private var reportError: String? { reportState.failure.map(AppModel.message) }
    private var historyError: String? { historyState.failure.map(AppModel.message) }
    @State private var displayedPeriodKey: String?
    @State private var displayedWindow: String?
    @State private var chartProgress = 0.0
    @State private var selectedDay: Int?
    @State private var appeared = false
    @State private var selectionHaptic = 0

    var body: some View {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                        if let fetchedAt = [overviewState.staleAt, reportState.staleAt,
                                            previousState.staleAt, historyState.staleAt].compactMap({ $0 }).min() {
                            StaleBanner(fetchedAt: fetchedAt)
                        }
                        if overview != nil || error == nil {
                            periodControls
                            spendingHero
                        }
                    }
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .padding(.top, Theme.Spacing.cardInner)
                    .padding(.bottom, Theme.Spacing.group)

                    VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                        if let overview {
                            if let report {
                                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                                    cumulativeChart(report)
                                    figureNotes
                                }
                                categories(report, overview: overview)
                                payees(report)
                            } else if let reportError {
                                figureNotes
                                EmptyStateView(symbol: "chart.xyaxis.line", title: reportError)
                            } else {
                                figureNotes
                                chartPlaceholder
                            }
                            if let history {
                                historyChart(history)
                            } else if let historyError {
                                EmptyStateView(symbol: "chart.bar", title: historyError)
                            } else {
                                chartPlaceholder
                            }
                        } else if error != nil {
                            UnreachableState(host: app.serverURL?.host ?? "server",
                                             retry: { Task { await load() } },
                                             changeServer: { showingSettings = true })
                        }
                    }
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .padding(.vertical, Theme.Spacing.group)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Tokens.background)
                }
                .opacity(appeared ? 1 : 0)
                .animation(Theme.Motion.stagger(0, reduceMotion: reduceMotion), value: appeared)
            }
            .background { DesignBackdrop() }
            .navigationTitle("Spending")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Settings", systemImage: "gear") { showingSettings = true }
                        .accessibilityLabel("Settings")
                }
            }
            .sheet(isPresented: $showingSettings) { SettingsScreen() }
            .task(id: asOf?.rawValue ?? "current") { await load() }
            .refreshable { await load() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { await load() } }
            }
            .onAppear { appeared = true }
            .sensoryFeedback(.selection, trigger: selectionHaptic)
    }

    private var spendingHero: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            HeroFigure(minor: overview?.flows.spendingCents, caption: "Spending this month", loading: overview == nil)
                .accessibilityIdentifier("overview.spending")
                .accessibilityLabel(overview.map { "Spending, \(app.money.format($0.flows.spendingCents))" } ?? "Spending loading")
            if let value = overview {
                NavigationLink {
                    RegisterView(initialFilter: RegisterFilter(startDate: value.period.startDate,
                        endDate: value.period.endDate, metric: "refunds"))
                } label: {
                    Text("Gross \(app.money.format(value.flows.grossCents)) · refunds \(app.money.format(value.flows.refundsCents))")
                        .font(Theme.Typography.helper)
                        .foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(minHeight: 44, alignment: .leading)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Gross spending, \(app.money.format(value.flows.grossCents)); refunds, \(app.money.format(value.flows.refundsCents)), show refunds")
            }
            Text(comparisonText)
                .font(Theme.Typography.bodyEmphasis)
                .foregroundStyle(Tokens.foreground)
                .fixedSize(horizontal: false, vertical: true)
                .redacted(reason: overview == nil && error == nil ? .placeholder : [])
            if let value = overview {
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.cardInner))
                    : AnyLayout(HStackLayout(alignment: .top, spacing: Theme.Spacing.group))
                layout {
                    secondaryFigure("Income", minor: value.flows.incomeCents, kind: .income)
                    if let report { secondaryFigure("Net", minor: report.netCents, kind: .neutral) }
                }
                .padding(.top, Theme.Spacing.grid)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var periodControls: some View {
        GlassEffectContainer(spacing: Theme.Spacing.grid * 2) {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                    periodLabel
                    HStack {
                        previousPeriodButton
                        Spacer(minLength: Theme.Spacing.grid)
                        nextPeriodButton
                    }
                }
            } else {
                HStack(spacing: Theme.Spacing.cardInner) {
                    previousPeriodButton
                    Spacer(minLength: Theme.Spacing.grid)
                    periodLabel
                    Spacer(minLength: Theme.Spacing.grid)
                    nextPeriodButton
                }
            }
        }
        .foregroundStyle(Tokens.foreground)
    }

    private var periodLabel: some View {
        VStack(spacing: Theme.Spacing.grid) {
            if let period = overview?.period {
                if let end = period.cycleEnd {
                    Text(HumanDate.range(period.startDate, end, timezone: app.household?.timezone ?? "UTC"))
                        .font(Theme.Typography.sectionHeader)
                        .accessibilityIdentifier("overview.monthRange")
                } else {
                    Text("Month dates unavailable").font(Theme.Typography.sectionHeader)
                }
                Text("Through \(HumanDate.range(period.endDate, period.endDate, timezone: app.household?.timezone ?? "UTC"))")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                    .accessibilityIdentifier("overview.throughDate")
            } else {
                Text("Month loading").font(Theme.Typography.sectionHeader)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var previousPeriodButton: some View {
        Button { asOf = overview?.period.previousAsOf; selectionHaptic += 1 } label: {
            Image(systemName: "chevron.left").frame(minWidth: 20, minHeight: 20)
        }
        .buttonStyle(SecondaryButtonStyle())
        .frame(minWidth: 44, minHeight: 44)
        .accessibilityLabel("Previous month")
        .disabled(overview?.period.previousAsOf == nil)
    }

    private var nextPeriodButton: some View {
        Button { asOf = overview?.period.nextAsOf; selectionHaptic += 1 } label: {
            Image(systemName: "chevron.right").frame(minWidth: 20, minHeight: 20)
        }
        .buttonStyle(SecondaryButtonStyle())
        .frame(minWidth: 44, minHeight: 44)
        .accessibilityLabel("Next month")
        .disabled(overview?.period.nextAsOf == nil)
    }

    private var comparisonText: String {
        guard let comparison = overview?.comparison else { return "Comparison loading" }
        guard comparison.available, let delta = comparison.deltaCents else {
            return comparison.reason ?? "No previous period to compare"
        }
        return delta == 0 ? "Same as last period" : "\(app.money.format(abs(delta))) \(delta < 0 ? "less" : "more") than last period"
    }

    private func secondaryFigure(_ title: String, minor: Int, kind: AmountText.Kind) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Text(title).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
            AmountText(minor: minor, kind: kind)
                .font(Theme.Typography.secondaryFigure)
                .fixedSize(horizontal: false, vertical: true)
                .contentTransition(reduceMotion ? .opacity : .numericText())
                .accessibilityLabel("\(title), \(app.money.format(minor))")
        }
    }

    private var figureNotes: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            HStack {
                Text("About these figures").font(Theme.Typography.helper).foregroundStyle(Tokens.mutedForeground)
                InfoButton(explanation: "Spending is gross spending less refunds.")
            }
        }
    }

    private struct PlotPoint: Identifiable {
        let id: Int
        let date: LedgerDate
        let daily: Int
        let cumulative: Int
    }

    private func points(_ days: [ReportDay]) -> [PlotPoint] {
        var cumulative = 0
        return days.enumerated().map { index, day in
            cumulative += day.spendingCents
            return PlotPoint(id: index, date: day.date, daily: day.spendingCents, cumulative: cumulative)
        }
    }

    private func cumulativeChart(_ value: PeriodReport) -> some View {
        let current = points(value.days)
        let prior = points(previousReport?.days ?? [])
        return VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            HStack {
                SectionHeader(title: "Spending over time")
                InfoButton(explanation: "Cumulative daily spending from the server's complete daily series. The dashed line is the previous period, aligned by day number.")
            }
            if current.isEmpty {
                EmptyStateView(symbol: "chart.xyaxis.line", title: "No spending in this period")
            } else {
                Chart {
                    ForEach(current) { point in
                        AreaMark(x: .value("Day", point.id), y: .value("Spending", Double(point.cumulative) * chartProgress))
                            .foregroundStyle(LinearGradient(colors: [Tokens.primary.opacity(0.34), Tokens.primary.opacity(0.02)], startPoint: .top, endPoint: .bottom))
                        LineMark(x: .value("Day", point.id), y: .value("Spending", Double(point.cumulative) * chartProgress),
                                 series: .value("Period", "This period"))
                            .foregroundStyle(Tokens.primary)
                            .lineStyle(StrokeStyle(lineWidth: 2.5))
                    }
                    ForEach(prior) { point in
                        LineMark(x: .value("Day", point.id), y: .value("Previous", Double(point.cumulative) * chartProgress),
                                 series: .value("Period", "Previous"))
                            .foregroundStyle(Tokens.mutedForeground)
                            .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
                    }
                    if let selectedDay, current.indices.contains(selectedDay) {
                        let point = current[selectedDay]
                        RuleMark(x: .value("Day", point.id))
                            .foregroundStyle(Tokens.primary.opacity(0.45))
                            .annotation(position: .top, alignment: .center) {
                                CardSurface {
                                    Text("\(HumanDate.label(point.date, today: overview?.period.today, timezone: app.household?.timezone ?? "UTC")): \(app.money.format(point.daily))")
                                        .font(Theme.Typography.helper)
                                        .foregroundStyle(Tokens.foreground)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        PointMark(x: .value("Day", point.id), y: .value("Spending", point.cumulative))
                            .foregroundStyle(Tokens.primary)
                            .symbolSize(70)
                    }
                }
                .chartYAxis {
                    AxisMarks(position: .leading) { axis in
                        AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                            .foregroundStyle(Tokens.mutedForeground.opacity(0.2))
                        AxisValueLabel {
                            if let amount = axis.as(Double.self) {
                                Text(ChartStyle.currencyLabel(Int(amount.rounded()), money: app.money))
                                    .foregroundStyle(Tokens.mutedForeground)
                            }
                        }
                    }
                }
                .chartXAxis {
                    AxisMarks(values: Array(Set([0, current.count / 2, current.count - 1])).sorted()) { axis in
                        AxisValueLabel {
                            if let index = axis.as(Int.self), current.indices.contains(index) {
                                Text(String(current[index].date.rawValue.suffix(5)).replacingOccurrences(of: "-", with: "/"))
                                    .foregroundStyle(Tokens.mutedForeground)
                            }
                        }
                    }
                }
                .chartXScale(domain: 0...max(1, current.count - 1))
                .chartXSelection(value: $selectedDay)
                .frame(height: 200)
                .chartPlotStyle { $0.clipped() }
                .accessibilityLabel("Cumulative spending chart. Current period \(app.money.format(value.spendingCents))")
                HStack(spacing: Theme.Spacing.group) {
                    Label("This period", systemImage: "line.diagonal").foregroundStyle(Tokens.primary)
                    if previousReport != nil {
                        Label("Previous", systemImage: "line.diagonal").foregroundStyle(Tokens.mutedForeground)
                    }
                }
                .font(Theme.Typography.helper)
            }
        }
    }

    private func categories(_ value: PeriodReport, overview: Overview) -> some View {
        let listed = overview.categories
        let remaining = value.categories.filter { category in
            !listed.contains { $0.categoryId == category.categoryId }
        }
        var otherFilter = RegisterFilter(startDate: value.startDate, endDate: value.endDate, metric: "spending")
        otherFilter.categories = Set(remaining.compactMap(\.categoryId))
        if otherFilter.categories.isEmpty { otherFilter.uncategorised = remaining.contains { $0.categoryId == nil } }
        return VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            SectionHeader(title: "Categories")
            if listed.isEmpty && overview.otherCategoryCents == 0 {
                EmptyStateView(symbol: "square.grid.2x2", title: "No category spending in this period")
            }
            ForEach(Array(listed.enumerated()), id: \.offset) { index, category in
                categoryLink(category.name, cents: category.cents, total: value.spendingCents,
                             index: index, filter: RegisterFilter(startDate: value.startDate, endDate: value.endDate,
                             categoryId: category.categoryId, uncategorised: category.categoryId == nil, metric: "spending"))
            }
            if overview.otherCategoryCents != 0 {
                categoryLink("Other", cents: overview.otherCategoryCents, total: value.spendingCents, index: 5,
                             filter: otherFilter)
            }
        }
    }

    private func categoryLink(_ name: String, cents: Int, total: Int, index: Int, filter: RegisterFilter) -> some View {
        NavigationLink {
            if reduceMotion {
                RegisterView(initialFilter: filter)
            } else {
                RegisterView(initialFilter: filter)
                    .navigationTransition(.zoom(sourceID: "category-\(index)", in: categoryTransition))
            }
        } label: {
            HStack(spacing: Theme.Spacing.cardInner) {
                if !typeSize.isAccessibilitySize { CategoryIcon(name: name) }
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    let layout = typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
                        : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner))
                    layout {
                        Text(name).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                        if !typeSize.isAccessibilitySize { Spacer(minLength: Theme.Spacing.grid) }
                        AmountText(minor: cents).font(Theme.Typography.rowAmount)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    GeometryReader { geometry in
                        Capsule().fill(Tokens.muted)
                            .overlay(alignment: .leading) {
                                Capsule().fill(Tokens.moneyOut)
                                    .frame(width: geometry.size.width * (total > 0 ? min(1, max(0, Double(cents) / Double(total))) : 0))
                            }
                    }
                    .frame(height: 6)
                }
            }
            .frame(minHeight: 52)
            .padding(.vertical, Theme.Spacing.grid)
            .contentShape(Rectangle())
            .matchedTransitionSource(id: "category-\(index)", in: categoryTransition)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(name), \(app.money.format(cents)), show transactions")
    }

    private func payees(_ value: PeriodReport) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            SectionHeader(title: "Top payees")
            if value.payees.isEmpty {
                EmptyStateView(symbol: "storefront", title: "No payee spending in this period")
            }
            ForEach(Array(value.payees.prefix(5).enumerated()), id: \.offset) { _, payee in
                if let name = payee.payeeName {
                    NavigationLink {
                        RegisterView(initialFilter: RegisterFilter(startDate: value.startDate, endDate: value.endDate, payee: name, metric: "spending"))
                    } label: {
                        HStack(spacing: 6) {
                            LedgerRow(title: name, subtitle: "\(payee.count) \(payee.count == 1 ? "transaction" : "transactions")",
                                      minor: payee.spendingCents, symbol: "storefront")
                            Image(systemName: "chevron.right").font(Theme.Typography.symbol).foregroundStyle(Tokens.mutedForeground)
                                .accessibilityHidden(true)
                        }
                    }
                    .buttonStyle(.plain)
                } else {
                    LedgerRow(title: "Unnamed payee", subtitle: "\(payee.count) \(payee.count == 1 ? "transaction" : "transactions")",
                              minor: payee.spendingCents, symbol: "storefront")
                }
            }
        }
    }

    private func monthLabel(_ month: String) -> String {
        guard let value = Int(month.suffix(2)), (1...12).contains(value) else { return month }
        return Calendar.current.shortMonthSymbols[value - 1]
    }

    private func historyChart(_ months: [HistoryMonth]) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            SectionHeader(title: "Six-month history")
            if months.isEmpty {
                EmptyStateView(symbol: "chart.bar", title: "History unavailable")
            } else {
                Chart {
                    ForEach(months, id: \.month) { month in
                        BarMark(x: .value("Month", monthLabel(month.month)), y: .value("Amount", Double(month.spendingCents) * chartProgress))
                            .position(by: .value("Flow", "Spending"))
                            .foregroundStyle(Tokens.moneyOut)
                        BarMark(x: .value("Month", monthLabel(month.month)), y: .value("Amount", Double(month.incomeCents) * chartProgress))
                            .position(by: .value("Flow", "Income"))
                            .foregroundStyle(Tokens.moneyIn)
                    }
                }
                .minimalCurrencyAxes(money: app.money)
                .frame(height: 190)
                .accessibilityLabel("Six-month spending and income history")
                HStack(spacing: Theme.Spacing.group) {
                    Label("Spending", systemImage: "square.fill").foregroundStyle(Tokens.moneyOut)
                    Label("Income", systemImage: "square.fill").foregroundStyle(Tokens.moneyIn)
                }
                .font(Theme.Typography.helper)
            }
        }
    }

    private var chartPlaceholder: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Spending over time").font(Theme.Typography.sectionHeader)
            RoundedRectangle(cornerRadius: 8).fill(Tokens.muted).frame(height: 180)
        }
        .redacted(reason: .placeholder)
    }

    private func load() async {
        let selectedDate = asOf
        let key = selectedDate?.rawValue ?? "current"
        if displayedPeriodKey != key {
            overviewState = .loading; reportState = .loading
            previousState = .loading; historyState = .loading
            displayedPeriodKey = key
            selectedDay = nil
        }
        let client = app.client
        let loader = CachedLoader(client: client)
        var query = [URLQueryItem(name: "period", value: "month")]
        if let selectedDate { query.append(URLQueryItem(name: "asOf", value: selectedDate.rawValue)) }
        var startedReports = false
        var startedHistory = false
        await loader.load(path: "overview", query: query,
                          refresh: { try await client.overview(asOf: selectedDate) }) { state in
            guard !Task.isCancelled, displayedPeriodKey == key else { return }
            withAnimation(Theme.Motion.smooth(reduceMotion: reduceMotion)) { overviewState = state }
            if case .loaded(let value, _, _) = state {
                let window = "\(value.period.startDate.rawValue):\(value.period.endDate.rawValue)"
                if displayedWindow != window {
                    displayedWindow = window
                    reportState = .loading; previousState = .loading; historyState = .loading
                    startedReports = false; startedHistory = false
                }
                if !startedReports {
                    startedReports = true
                    Task { await loadReports(period: value.period, key: key, window: window) }
                }
                // An Overview cached before household months has no month key.
                // History waits for the fresh response, which carries one.
                if !startedHistory, let month = value.period.month {
                    startedHistory = true
                    Task { await loadHistory(endMonth: month, key: key, window: window) }
                }
            }
        }
    }

    private func loadReports(period: OverviewPeriod, key: String, window: String) async {
        let client = app.client
        let loader = CachedLoader(client: client)
        let start = period.startDate
        let end = period.endDate
        async let periodLoad: Void = loader.load(
            path: "reports/period",
            query: [URLQueryItem(name: "startDate", value: start.rawValue), URLQueryItem(name: "endDate", value: end.rawValue)],
            refresh: { try await client.periodReport(startDate: start, endDate: end) }
        ) { (state: LoadState<PeriodReport>) in
            guard !Task.isCancelled, displayedPeriodKey == key, displayedWindow == window else { return }
            withAnimation(Theme.Motion.smooth(reduceMotion: reduceMotion)) {
                reportState = state
                if state.value != nil { chartProgress = 1 }
            }
        }
        if let previous = period.previousAsOf {
            async let priorLoad: Void = loadPrevious(previous, key: key, window: window, loader: loader, client: client)
            _ = await (periodLoad, priorLoad)
        } else {
            _ = await periodLoad
        }
    }

    private func loadHistory(endMonth: String, key: String, window: String) async {
        let client = app.client
        await CachedLoader(client: client).load(
            path: "reports/history",
            query: [URLQueryItem(name: "months", value: "6"), URLQueryItem(name: "endMonth", value: endMonth)],
            refresh: { try await client.history(months: 6, endMonth: endMonth) }
        ) { (state: LoadState<[HistoryMonth]>) in
            guard !Task.isCancelled, displayedPeriodKey == key, displayedWindow == window else { return }
            withAnimation(Theme.Motion.smooth(reduceMotion: reduceMotion)) { historyState = state }
        }
    }

    private func loadPrevious(_ asOf: LedgerDate, key: String, window: String,
                              loader: CachedLoader, client: APIClient) async {
        guard let prior = try? await client.overview(asOf: asOf) else { return }
        guard displayedPeriodKey == key, displayedWindow == window else { return }
        let start = prior.period.startDate
        let end = prior.period.endDate
        await loader.load(path: "reports/period",
                          query: [URLQueryItem(name: "startDate", value: start.rawValue), URLQueryItem(name: "endDate", value: end.rawValue)],
                          refresh: { try await client.periodReport(startDate: start, endDate: end) }) { (state: LoadState<PeriodReport>) in
            guard !Task.isCancelled, displayedPeriodKey == key, displayedWindow == window else { return }
            withAnimation(Theme.Motion.smooth(reduceMotion: reduceMotion)) { previousState = state }
        }
    }
}
