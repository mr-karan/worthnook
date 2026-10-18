import Charts
import SwiftUI
import WorthnookKit

struct RegisterFilter {
    enum Period: String, CaseIterable { case open = "All dates", month = "This month", previousMonth = "Last month", custom = "Custom range" }
    var query = ""
    var period: Period = .month
    var startDate: LedgerDate?
    var endDate: LedgerDate?
    var accounts: Set<String> = []
    var categories: Set<String> = []
    var statuses: Set<String> = []
    var types: Set<String> = []
    var flow: String?
    var metric: String?
    var payee: String?
    var uncategorised = false

    init(startDate: LedgerDate? = nil, endDate: LedgerDate? = nil, categoryId: String? = nil,
         payee: String? = nil, flow: String? = nil,
         uncategorised: Bool = false, metric: String? = nil) {
        self.startDate = startDate; self.endDate = endDate
        self.period = startDate == nil && endDate == nil ? .month : .custom
        if let categoryId { categories.insert(categoryId) }
        self.payee = payee; self.flow = flow
        self.uncategorised = uncategorised; self.metric = metric
    }

    func search(cursor: String? = nil) -> SearchQuery {
        var request = SearchQuery()
        request.query = query.isEmpty ? nil : query
        request.startDate = startDate; request.endDate = endDate
        request.accountId = accounts.sorted(); request.categoryId = categories.sorted()
        request.filterStatus = statuses.sorted(); request.filterType = types.sorted()
        request.filterFlow = flow; request.filterPayee = payee.map { [$0] } ?? []; request.metric = metric
        request.cursor = cursor; request.limit = 50
        request.uncategorised = uncategorised ? "true" : nil
        if startDate != nil && endDate != nil { request.totals = "register"; request.filterGrouping = "date" }
        return request
    }
}

struct RegisterView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppModel.self) private var app
    let showsLargeTitle: Bool
    let couldNotRead: CouldNotReadLine?
    /// A change reloads the rows, for example after bank messages were added.
    let reload: Int
    let onRefresh: () async -> Void
    @State private var groups: [CategoryGroup] = []
    @State private var filter: RegisterFilter
    @State private var rows: [WorthnookKit.Transaction] = []
    @State private var totals: RegisterTotals?
    @State private var report: PeriodReport?
    @State private var householdToday: LedgerDate?
    @State private var chartAppeared = false
    @State private var appeared = false
    @State private var selectionFeedback = 0
    @Namespace private var rowTransition
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var nextCursor: String?
    @State private var loading = false
    @State private var error: String?
    @State private var unreachable = false
    @State private var showingSettings = false
    @State private var staleAt: Date?
    @State private var reportStaleAt: Date?
    @State private var monthDatesStaleAt: Date?
    @State private var fullMonthEnd: LedgerDate?
    @State private var renderedQuery: String?
    @State private var accounts: [Account] = []
    @State private var categories: [WorthnookKit.Category] = []
    @State private var editID: String?
    @State private var customStart: LedgerDate?
    @State private var customEnd: LedgerDate?
    @State private var showingCustom = false
    @State private var preparedPeriod: RegisterFilter.Period?

    init(initialFilter: RegisterFilter = RegisterFilter(), showsLargeTitle: Bool = false,
         couldNotRead: CouldNotReadLine? = nil, reload: Int = 0, onRefresh: @escaping () async -> Void = {}) {
        self.showsLargeTitle = showsLargeTitle
        self.couldNotRead = couldNotRead
        self.reload = reload
        self.onRefresh = onRefresh
        _filter = State(initialValue: initialFilter)
    }

    var body: some View {
        List {
            if unreachable && rows.isEmpty {
                Section {
                    UnreachableState(host: app.serverURL?.host ?? "server",
                                     retry: { Task { await retryLoad() } },
                                     changeServer: { showingSettings = true })
                        .listRowSeparator(.hidden)
                        .listRowBackground(Tokens.background)
                }
            } else {
            if let couldNotRead {
                Section {
                    couldNotRead
                        .padding(.horizontal, Theme.Spacing.gutter)
                        .listRowBackground(Tokens.background)
                        .listRowSeparator(.hidden)
                }
            }
            Section {
                Picker("Period", selection: Binding(get: { filter.period }, set: { period in
                    selectionFeedback += 1
                    if period == .custom { customStart = filter.startDate; customEnd = filter.endDate; showingCustom = true }
                    else { Task { await selectPeriod(period) } }
                })) {
                    ForEach(RegisterFilter.Period.allCases, id: \.self) { period in
                        Text(period.rawValue).tag(period)
                    }
                }
                .pickerStyle(.menu)
                .padding(.horizontal, Theme.Spacing.gutter)
                .listRowBackground(Tokens.background)
                .listRowSeparator(.hidden)
                .accessibilityIdentifier("registerPeriod")
                if let start = filter.startDate, let end = filter.endDate {
                    VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                        Text(HumanDate.range(start, fullMonthEnd ?? end, timezone: app.household?.timezone ?? "UTC"))
                        if filter.period == .month {
                            Text("Through \(HumanDate.range(end, end, timezone: app.household?.timezone ?? "UTC"))")
                        }
                    }
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .accessibilityIdentifier("register.monthRange")
                }
                if filter.startDate != nil && filter.endDate != nil {
                    CardSurface {
                        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                            if typeSize.isAccessibilitySize {
                                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                                    periodNet
                                    periodFlows
                                }
                            } else {
                                ViewThatFits(in: .horizontal) {
                                    HStack(alignment: .top, spacing: Theme.Spacing.group) {
                                        periodNet
                                        Spacer(minLength: Theme.Spacing.grid)
                                        periodFlows
                                    }
                                    VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                                        periodNet
                                        periodFlows
                                    }
                                }
                            }
                        }
                    }
                    .listRowInsets(EdgeInsets(top: 8, leading: Theme.Spacing.gutter, bottom: 8, trailing: Theme.Spacing.gutter))
                    .listRowBackground(Tokens.background)
                    .listRowSeparator(.hidden)
                    .opacity(appeared ? 1 : 0)
                    .animation(Theme.Motion.stagger(0, reduceMotion: reduceMotion), value: appeared)
                }
                if let report, filter.startDate != nil, filter.endDate != nil, report.days.count >= 7 {
                    CardSurface {
                        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                            SectionHeader(title: "Daily spending")
                            Chart(report.days, id: \.date.rawValue) { day in
                                BarMark(x: .value("Day", day.date.rawValue), y: .value("Spending", chartAppeared ? day.spendingCents : 0))
                                    .foregroundStyle(Tokens.moneyOut)
                                    .cornerRadius(3)
                                    .accessibilityLabel(dateHeading(day.date.rawValue))
                                    .accessibilityValue(app.money.format(day.spendingCents))
                            }
                            // A categorical axis labels every day and the labels collide, so the
                            // period's two ends are plain text under the bars instead.
                            .chartXAxis(.hidden)
                            .chartYAxis(.hidden)
                            .frame(height: typeSize.isAccessibilitySize ? 88 : 52)
                            .accessibilityLabel("Daily spending for this period")
                            if let first = report.days.first, let last = report.days.last {
                                HStack {
                                    Text(dateHeading(first.date.rawValue))
                                    Spacer(minLength: Theme.Spacing.grid)
                                    Text(dateHeading(last.date.rawValue))
                                }
                                .font(Theme.Typography.helper)
                                .foregroundStyle(Tokens.mutedForeground)
                                .lineLimit(1)
                                .accessibilityHidden(true)
                            }
                        }
                    }
                    .padding(.horizontal, Theme.Spacing.gutter)
                    .listRowBackground(Tokens.background)
                    .listRowSeparator(.hidden)
                    .onAppear { withAnimation(Theme.Motion.smooth(reduceMotion: reduceMotion)) { chartAppeared = true } }
                }
                ScrollView(.horizontal) {
                    HStack {
                        Menu { ForEach(accounts) { account in
                            Button { selectionFeedback += 1; toggle(account.id, in: &filter.accounts) } label: { Label(account.name, systemImage: filter.accounts.contains(account.id) ? "checkmark.circle.fill" : "circle") }
                        } } label: { filterChip("Account", values: filter.accounts.sorted().map { id in accounts.first(where: { $0.id == id })?.name ?? id }, selected: !filter.accounts.isEmpty) }
                        Menu { ForEach(categories) { category in
                            Button { selectionFeedback += 1; toggle(category.id, in: &filter.categories) } label: { Label(category.name, systemImage: filter.categories.contains(category.id) ? "checkmark.circle.fill" : "circle") }
                        } } label: { filterChip("Category", values: filter.categories.sorted().map { id in categories.first(where: { $0.id == id })?.name ?? id }, selected: !filter.categories.isEmpty) }
                        Menu { ForEach(["cleared", "uncleared", "reconciled"], id: \.self) { value in
                            Button { selectionFeedback += 1; toggle(value, in: &filter.statuses) } label: { Label(filterLabel(value), systemImage: filter.statuses.contains(value) ? "checkmark.circle.fill" : "circle") }
                        } } label: { filterChip("Status", values: filter.statuses.sorted().map(filterLabel), selected: !filter.statuses.isEmpty) }
                        Menu { ForEach(["standard", "transfer", "reconciliation"], id: \.self) { value in
                            Button { selectionFeedback += 1; toggle(value, in: &filter.types) } label: { Label(filterLabel(value), systemImage: filter.types.contains(value) ? "checkmark.circle.fill" : "circle") }
                        } } label: { filterChip("Type", values: filter.types.sorted().map(filterLabel), selected: !filter.types.isEmpty) }
                        Menu { ForEach(["All", "in", "out", "spend"], id: \.self) { value in
                            Button(filterLabel(value)) { selectionFeedback += 1; filter.flow = value == "All" ? nil : value }
                        } } label: { ChipLabel(title: "Flow: \(filter.flow.map(filterLabel) ?? "All")", selected: filter.flow != nil).frame(minHeight: 44) }
                        if let payee = filter.payee { ChipLabel(title: "Payee: \(payee)", selected: true) }
                        if filter.uncategorised { ChipLabel(title: "Uncategorised", selected: true) }
                        if let metric = filter.metric { ChipLabel(title: "Metric: \(filterLabel(metric))", selected: true) }
                    }.padding(.vertical, Theme.Spacing.grid)
                }.scrollIndicators(.hidden).listRowBackground(Tokens.background).listRowSeparator(.hidden)
            }
            if let staleAt = monthDatesStaleAt ?? staleAt ?? reportStaleAt { Section { StaleBanner(fetchedAt: staleAt) } }
            if let error { Section { UnavailableValue(reason: error) } }
            if !unreachable && filter.startDate != nil && filter.endDate != nil && totals == nil && !loading {
                Section { UnavailableValue(reason: error ?? "Server totals unavailable") }
            }
            ForEach(grouped, id: \.date) { group in
                Section {
                    ForEach(Array(group.rows.enumerated()), id: \.element.id) { index, row in
                        NavigationLink {
                            if reduceMotion {
                                TransactionDetailView(transactionID: row.id)
                            } else {
                                TransactionDetailView(transactionID: row.id)
                                    .navigationTransition(.zoom(sourceID: row.id, in: rowTransition))
                            }
                        } label: { rowView(row) }
                            .matchedTransitionSource(id: row.id, in: rowTransition)
                            .opacity(appeared ? 1 : 0)
                            .animation(Theme.Motion.stagger(index, reduceMotion: reduceMotion), value: appeared)
                            .swipeActions(edge: .trailing) {
                                Button("Edit") { editID = row.id }.tint(Tokens.primary)
                            }
                            .listRowSeparator(.hidden)
                            .listRowBackground(Tokens.card)
                            .onAppear { if row.id == rows.last?.id { Task { await loadMore() } } }
                    }
                } header: {
                    dateHeader(group.date)
                        .listRowBackground(Tokens.background)
                }
            }
            if loading { Section { ProgressView().frame(maxWidth: .infinity) } }
            if !loading && rows.isEmpty && error == nil { Section { EmptyStateView(symbol: "tray", title: "No transactions found.") } }
            }
        }
        .listStyle(.plain)
        .listRowSeparator(.hidden)
        .scrollContentBackground(.hidden)
        .background { DesignBackdrop() }
        .navigationTitle("Activity")
        .navigationBarTitleDisplayMode(showsLargeTitle ? .large : .inline)
        .searchable(text: $filter.query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Payee, notes, references")
        .sensoryFeedback(.selection, trigger: selectionFeedback)
        .onAppear { appeared = true }
        .sheet(isPresented: $showingSettings) { SettingsScreen() }
        .sheet(isPresented: $showingCustom) {
            NavigationStack { Form {
                HouseholdDatePicker(title: "From", date: $customStart, timezone: app.household?.timezone ?? "UTC")
                HouseholdDatePicker(title: "Through", date: $customEnd, timezone: app.household?.timezone ?? "UTC")
            }.navigationTitle("Custom range").navigationBarTitleDisplayMode(.inline).toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Apply") {
                    filter.startDate = customStart; filter.endDate = customEnd
                    filter.period = .custom; preparedPeriod = .custom; fullMonthEnd = nil; monthDatesStaleAt = nil
                    showingCustom = false
                }.disabled(customStart == nil || customEnd == nil || (customStart?.rawValue ?? "") > (customEnd?.rawValue ?? "")) }
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { showingCustom = false } }
            } }.environment(\.calendar, householdCalendar)
        }
        .sheet(isPresented: Binding(get: { editID != nil }, set: { if !$0 { editID = nil } })) {
            if let editID { NavigationStack { TransactionDetailView(transactionID: editID, startEditing: true) } }
        }
        .task(id: filterSignature) {
            await retryLoad()
        }
        .refreshable { await app.refreshHousehold(); await onRefresh(); await retryLoad() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await onRefresh(); await retryLoad() } }
        }
        .onChange(of: reload) { Task { await retryLoad() } }
    }

    private func retryLoad() async {
        if preparedPeriod != filter.period || filter.period == .month || filter.period == .previousMonth {
            guard await preparePeriod(filter.period) else {
                rows = []; totals = nil; nextCursor = nil; renderedQuery = nil
                return
            }
        }
        await loadFirst()
    }

    private var filterSignature: String {
        "\(filter.query)|\(filter.period.rawValue)|\(filter.startDate?.rawValue ?? "")|\(filter.endDate?.rawValue ?? "")|\(filter.accounts.sorted())|\(filter.categories.sorted())|\(filter.statuses.sorted())|\(filter.types.sorted())|\(filter.flow ?? "")|\(filter.metric ?? "")|\(filter.uncategorised)"
    }
    private func toggle(_ value: String, in set: inout Set<String>) { if !set.insert(value).inserted { set.remove(value) } }
    private func smallFigure(_ title: String, minor: Int?) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Text(title).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
            Text(minor.map(app.money.format) ?? "…").font(Theme.Typography.rowAmount).monospacedDigit()
                .fixedSize(horizontal: false, vertical: true)
                .contentTransition(reduceMotion ? .opacity : .numericText())
                .redacted(reason: minor == nil ? .placeholder : [])
                .accessibilityLabel("\(title) \(minor.map(app.money.format) ?? "loading")")
        }
    }
    private func filterLabel(_ value: String) -> String {
        switch value {
        case "in": "Money in"
        case "out": "Money out"
        case "spend": "Spending"
        case "standard": "Standard"
        case "reconciled": "Reconciled (locked)"
        case "reconciliation": "Reconciliation adjustment"
        default: value.capitalized
        }
    }

    private var periodNet: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Text("Period net").font(Theme.Typography.heroCaption).foregroundStyle(Tokens.mutedForeground)
            Text(totals.map { app.money.format($0.netCents) } ?? "…")
                .font(.system(.title, design: .rounded, weight: .semibold))
                .monospacedDigit()
                .fixedSize(horizontal: false, vertical: true)
                .contentTransition(reduceMotion ? .opacity : .numericText())
                .redacted(reason: totals == nil ? .placeholder : [])
                .accessibilityLabel(totals.map { "Period net \(app.money.format($0.netCents))" } ?? "Period net loading")
        }
    }

    private var periodFlows: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            smallFigure("All money in", minor: totals?.inflowCents)
            smallFigure("All money out", minor: totals?.outflowCents)
        }
    }

    private func filterChip(_ title: String, values: [String], selected: Bool) -> some View {
        ChipLabel(title: values.isEmpty ? title : "\(title): \(values.joined(separator: ", "))", selected: selected)
            .frame(minHeight: 44)
    }

    private func dateHeader(_ date: String) -> some View {
        let net = totals?.groupNets.first(where: { $0.key == date })
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner))
        return layout {
            Text(dateHeading(date)).font(Theme.Typography.sectionHeader)
            if !typeSize.isAccessibilitySize { Spacer(minLength: Theme.Spacing.cardInner) }
            if let net {
                AmountText(minor: net.netCents, style: .signed, kind: .neutral)
                    .font(Theme.Typography.rowSubtitle)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .foregroundStyle(Tokens.foreground)
    }

    private func dateHeading(_ rawDate: String) -> String {
        guard let householdToday, let date = LedgerDate(rawValue: rawDate) else { return rawDate }
        return HumanDate.label(date, today: householdToday, timezone: app.household?.timezone ?? "UTC")
    }
    private var householdCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: app.household?.timezone ?? "UTC") ?? .gmt
        return calendar
    }
    private func selectPeriod(_ period: RegisterFilter.Period) async {
        guard period != filter.period else { return }
        _ = await preparePeriod(period)
    }
    private func loadMonthOverview(asOf: LedgerDate? = nil) async throws -> Overview {
        var query = [URLQueryItem(name: "period", value: "month")]
        if let asOf { query.append(URLQueryItem(name: "asOf", value: asOf.rawValue)) }
        let client = app.client
        do {
            return try await client.overview(asOf: asOf)
        } catch let failure as APIError {
            guard case .unreachable = failure,
                  let cached = await client.cached(Overview.self, path: "overview", query: query) else { throw failure }
            monthDatesStaleAt = cached.fetchedAt
            return cached.value
        }
    }

    private func preparePeriod(_ period: RegisterFilter.Period) async -> Bool {
        do {
            var start = filter.startDate
            var end = filter.endDate
            var monthEnd: LedgerDate?
            if period == .month || period == .previousMonth {
                monthDatesStaleAt = nil
                let current = try await loadMonthOverview()
                householdToday = current.period.today
                let selected: Overview
                if period == .previousMonth {
                    guard let previousAsOf = current.period.previousAsOf else {
                        error = "Previous month dates unavailable"; return false
                    }
                    selected = try await loadMonthOverview(asOf: previousAsOf)
                } else {
                    selected = current
                }
                start = selected.period.startDate; end = selected.period.endDate; monthEnd = selected.period.cycleEnd
            } else if period == .open { start = nil; end = nil; monthDatesStaleAt = nil }
            let client = app.client
            async let accountRequest = client.accounts()
            async let groupRequest = client.categoryGroups()
            async let categoryRequest = client.categories()
            if let fetched = try? await accountRequest { accounts = fetched }
            if let fetched = try? await categoryRequest { categories = fetched }
            if let fetched = try? await groupRequest { groups = fetched }
            filter.startDate = start; filter.endDate = end; filter.period = period; fullMonthEnd = monthEnd
            preparedPeriod = period; error = nil; unreachable = false
            return true
        } catch {
            self.error = AppModel.message(for: error)
            if let failure = error as? APIError, case .unreachable = failure { unreachable = true }
            return false
        }
    }
    private func loadFirst() async {
        let signature = filterSignature
        let request = filter.search()
        if renderedQuery != signature {
            rows = []; totals = nil; report = nil; reportStaleAt = nil; chartAppeared = false; nextCursor = nil; staleAt = nil; error = nil; unreachable = false
            renderedQuery = signature
        }
        loading = true
        let client = app.client
        await CachedLoader(client: client).load(path: "transactions/search", query: request.parameters,
                                                refresh: { try await client.search(request) }) { state in
            guard signature == filterSignature else { return }
            switch state {
            case .loading:
                break
            case let .loaded(page, fetchedAt, stale):
                rows = page.transactions; totals = page.totals; nextCursor = page.nextCursor
                staleAt = stale ? fetchedAt : nil; error = nil; unreachable = false; loading = false
            case let .failed(failure):
                rows = []; totals = nil; nextCursor = nil; staleAt = nil
                error = AppModel.message(for: failure)
                if case .unreachable = failure { unreachable = true }
                loading = false
            }
        }
        if let start = filter.startDate, let end = filter.endDate {
            await CachedLoader(client: client).load(
                path: "reports/period",
                query: [URLQueryItem(name: "startDate", value: start.rawValue), URLQueryItem(name: "endDate", value: end.rawValue)],
                refresh: { try await client.periodReport(startDate: start, endDate: end) }
            ) { state in
                guard signature == filterSignature else { return }
                if case let .loaded(value, fetchedAt, stale) = state {
                    withAnimation(Theme.Motion.smooth(reduceMotion: reduceMotion)) { report = value }
                    reportStaleAt = stale ? fetchedAt : nil
                }
            }
        }
    }
    private func loadMore() async {
        guard let cursor = nextCursor, !loading else { return }
        let signature = filterSignature
        let request = filter.search(cursor: cursor)
        loading = true; defer { loading = false }
        do {
            let page = try await app.client.search(request)
            guard signature == filterSignature else { return }
            rows.append(contentsOf: page.transactions); nextCursor = page.nextCursor; error = nil
        } catch {
            guard signature == filterSignature else { return }
            self.error = AppModel.message(for: error)
        }
    }
    private var grouped: [(date: String, rows: [WorthnookKit.Transaction])] {
        var dates: [String] = []; var groups: [String: [WorthnookKit.Transaction]] = [:]
        for row in rows { if groups[row.date.rawValue] == nil { dates.append(row.date.rawValue) }; groups[row.date.rawValue, default: []].append(row) }
        return dates.map { ($0, groups[$0] ?? []) }
    }
    private func rowView(_ row: WorthnookKit.Transaction) -> some View {
        let category = categories.first(where: { $0.id == row.categoryId })
        let name = category?.name ?? "Uncategorised"
        return HStack(spacing: Theme.Spacing.cardInner) {
            if !typeSize.isAccessibilitySize { CategoryIcon(name: name).accessibilityHidden(true) }
            LedgerRow(title: row.payeeName ?? "Unknown payee",
                      subtitle: "\(name) · \(accounts.first(where: { $0.id == row.accountId })?.name ?? "Unknown account")",
                      minor: row.amountCents,
                      symbol: CategoryIcon.symbol(for: name), showIcon: false,
                      amountKind: .init(row: row, categories: categories, groups: groups))
                .accessibilityLabel("\(row.payeeName ?? "Unknown payee"), \(name), \(app.money.formatSigned(row.amountCents))")
        }
    }
}
