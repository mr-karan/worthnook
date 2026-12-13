import SwiftUI
import WorthnookKit

enum PlanFilter: String, CaseIterable, Identifiable {
    case all, overspent, underfunded
    var id: String { rawValue }
    func title(_ count: Int) -> String {
        switch self {
        case .all: "All"
        case .overspent: "\(count) overspent"
        case .underfunded: "\(count) need money"
        }
    }
    func includes(_ category: BudgetCategoryPlan) -> Bool {
        switch self {
        case .all: true
        case .overspent: category.status.isOverspent
        case .underfunded: category.status == .underfunded
        }
    }
}

struct PlanSheetRoute: Identifiable, Hashable {
    enum Start: Hashable { case detail, move, cover }
    let categoryId: String
    let start: Start
    var id: String { "\(categoryId)-\(start)" }
}

struct PlanScreen: View {
    @Environment(AppModel.self) private var app
    @Binding var openCategory: String?
    @State private var model = PlanModel()
    @State private var filter: PlanFilter = .all
    @FocusState private var searching: Bool
    @State private var query = ""
    @State private var route: PlanSheetRoute?
    @State private var showingSettings = false
    @State private var showingAccounts = false
    @State private var adding: CategoryEditorRoute?
    @State private var monthHaptic = 0

    private struct LoadKey: Hashable { let month: String?; let revision: Int }

    var body: some View {
        NavigationStack {
            content
                .background { DesignBackdrop() }
                .navigationTitle(model.plan.map { BudgetMonth.title($0.month) } ?? "Plan")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { toolbar }
                .safeAreaBar(edge: .top) { if model.plan != nil { header } }
                .sheet(item: $route) { route in
                    CategorySheet(model: model, route: route)
                }
                .sheet(isPresented: $showingSettings) { SettingsScreen() }
                .sheet(item: $adding) { route in CategoryEditorSheet(route: route) }
                .navigationDestination(isPresented: $showingAccounts) { AccountsScreen() }
                .alert("Plan not changed", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
                    Button("OK", role: .cancel) { model.error = nil }
                } message: { Text(model.error ?? "") }
                .task(id: LoadKey(month: model.requestedMonth, revision: app.launchRevision)) { await model.load(app) }
                .refreshable { await model.reload(app) }
                // A plan write changes Ready to Assign and bill coverage, which bootstrap carries for the other tabs.
                .onChange(of: model.writeCount) { Task { await app.refresh() } }
                .sensoryFeedback(.selection, trigger: monthHaptic)
                .sensoryFeedback(.selection, trigger: filter)
                .sensoryFeedback(.success, trigger: model.writeCount)
                .onChange(of: openCategory, initial: true) { openRequestedCategory() }
                .onChange(of: model.plan) { openRequestedCategory() }
        }
    }

    private func openRequestedCategory() {
        guard let id = openCategory else { return }
        guard model.requestedMonth == nil else { model.requestedMonth = nil; return }
        guard let plan = model.plan else { return }
        openCategory = nil
        if plan.category(id) != nil { route = PlanSheetRoute(categoryId: id, start: .detail) }
    }

    @ViewBuilder private var content: some View {
        switch model.state {
        case .loading:
            List {
                ForEach(0..<6, id: \.self) { _ in
                    HStack { Text("Category name"); Spacer(); Text("₹00,000.00") }
                        .listRowBackground(Tokens.background)
                }
            }
            .redacted(reason: .placeholder)
            .scrollContentBackground(.hidden)
        case .failed(let failure):
            ScrollView {
                // Only a network fault is "can't reach"; anything else says what went wrong.
                if failure == .unreachable {
                    UnreachableState(host: app.serverHost,
                                     retry: { Task { await model.reload(app) } },
                                     changeServer: { showingSettings = true })
                } else {
                    EmptyStateView(symbol: "exclamationmark.triangle", title: failure.message,
                                   action: { Task { await model.reload(app) } })
                }
            }
        case .loaded(let plan, _, _):
            planList(plan)
        }
    }

    private func planList(_ plan: BudgetPlan) -> some View {
        let groups = plan.groups.compactMap { group -> (BudgetGroupPlan, [BudgetCategoryPlan])? in
            let rows = group.categories.filter { category in
                filter.includes(category) && (query.isEmpty || category.categoryName.localizedCaseInsensitiveContains(query)
                                               || group.groupName.localizedCaseInsensitiveContains(query))
            }
            return rows.isEmpty ? nil : (group, rows)
        }
        return List {
            if query.isEmpty {
                ReadyToAssignCapsule(plan: plan, model: model)
                    .ledgerListRow()
                    .listRowSeparator(.hidden)
            }
            if let fetchedAt = model.state.staleAt {
                StaleBanner(fetchedAt: fetchedAt)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
            }
            if plan.groups.isEmpty {
                EmptyStateView(symbol: "square.grid.2x2", title: "No categories yet",
                               hint: "Add a group such as Essentials, then the categories you give money to.",
                               action: { adding = CategoryEditorRoute(kind: .group) }, actionTitle: "Add a group")
                    .listRowBackground(Tokens.background)
            } else if groups.isEmpty {
                EmptyStateView(symbol: "magnifyingglass", title: "No matching categories",
                               action: { filter = .all; query = "" }, actionTitle: "Show all")
                    .listRowBackground(Tokens.background)
            }
            ForEach(groups, id: \.0.groupId) { group, rows in
                Section {
                    ForEach(rows) { category in
                        PlanRow(category: category) { route = PlanSheetRoute(categoryId: category.categoryId, start: .detail) }
                            .ledgerListRow()
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                if category.status.isOverspent {
                                    Button("Cover", systemImage: "arrow.down.to.line") {
                                        route = PlanSheetRoute(categoryId: category.categoryId, start: .cover)
                                    }
                                    .tint(Tokens.destructive)
                                }
                                if category.canFundAnotherCategory {
                                    Button("Move", systemImage: "arrow.left.arrow.right") {
                                        route = PlanSheetRoute(categoryId: category.categoryId, start: .move)
                                    }
                                    .tint(Tokens.primary)
                                }
                            }
                    }
                } header: {
                    ListSectionHeader(title: group.groupName, detail: rows.count == group.categories.count ? app.money.formatSigned(group.totals.availableCents) : nil)
                        .contextMenu {
                            // The server owns the card payment group: it holds one envelope per card.
                            if !group.categories.allSatisfy(\.isCreditCardPayment) {
                                Button("Add category here", systemImage: "plus") { adding = CategoryEditorRoute(kind: .category(groupId: group.groupId)) }
                                Button("Rename group", systemImage: "pencil") {
                                    adding = CategoryEditorRoute(kind: .renameGroup(id: group.groupId, name: group.groupName))
                                }
                            }
                        }
                }
            }
            if filter == .all && query.isEmpty {
                Section {
                    LabeledContent("Targets need this month", value: app.money.format(plan.targetsNeededCents))
                    LabeledContent("Still to assign for targets", value: app.money.format(plan.underfundedCents))
                }
                .font(Theme.Typography.rowSubtitle)
                .foregroundStyle(Tokens.mutedForeground)
                .listRowBackground(Tokens.background)
            }
        }
        .listStyle(.plain)
        .listRowSeparatorTint(Tokens.border)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .scrollEdgeEffectHidden(true, for: .top)
        // A new filter is a new list from the top, so rows never slide or reflow under the finger.
        .id(filter)
    }

    @ViewBuilder private var header: some View {
        if let plan = model.plan {
            let categories = plan.groups.flatMap(\.categories)
            HStack(spacing: Theme.Spacing.grid * 2) {
                Image(systemName: "magnifyingglass").foregroundStyle(Tokens.mutedForeground)
                TextField("Find a category", text: $query)
                    .autocorrectionDisabled()
                    .focused($searching)
                    .submitLabel(.search)
                    .accessibilityIdentifier("plan.search")
                if !query.isEmpty {
                    Button("Clear", systemImage: "xmark.circle.fill") {
                        query = ""
                        searching = false
                    }
                        .labelStyle(.iconOnly)
                }
                Menu {
                    Picker("Categories", selection: $filter) {
                        ForEach(PlanFilter.allCases) { option in
                            Text(option.title(categories.filter(option.includes).count)).tag(option)
                        }
                    }
                } label: {
                    Label(filter == .all ? "All" : filter.title(categories.filter(filter.includes).count),
                          systemImage: filter == .all ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
                        .font(Theme.Typography.rowSubtitle)
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("plan.filter")
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.grid)
            .background(Tokens.background)
            .overlay(alignment: .bottom) { Rule() }
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Menu {
                Button("Accounts", systemImage: "building.columns") { showingAccounts = true }
                    .accessibilityIdentifier("plan.accounts")
                Button("Settings", systemImage: "gearshape") { showingSettings = true }
                    .accessibilityIdentifier("plan.settings")
                Divider()
                Button("Add category", systemImage: "plus.square") { adding = CategoryEditorRoute(kind: .category(groupId: nil)) }
                    .disabled(model.plan?.groups.isEmpty ?? true)
                Button("Add group", systemImage: "folder.badge.plus") { adding = CategoryEditorRoute(kind: .group) }
            } label: {
                Label("More", systemImage: "ellipsis")
            }
            .accessibilityIdentifier("plan.more")
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button("Previous month", systemImage: "chevron.left") { model.step(by: -1); monthHaptic += 1 }
                .disabled(model.plan == nil || model.writing)
            Button("Next month", systemImage: "chevron.right") { model.step(by: 1); monthHaptic += 1 }
                .disabled(model.plan == nil || model.writing)
        }
    }
}

private struct ReadyToAssignCapsule: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var typeSize
    let plan: BudgetPlan
    let model: PlanModel
    @State private var choosing = false

    /// Over-assigned money is a status, so it takes the soft over fill; otherwise the lead figure sits in the teal panel.
    private var over: Bool { plan.readyToAssign < 0 }

    private var headline: (label: String, cents: Int?) {
        if over { return ("Assigned more than you have", plan.readyToAssign) }
        if plan.readyToAssign > 0 { return ("Ready to Assign", plan.readyToAssign) }
        if let row = plan.groups.flatMap(\.categories).first(where: { $0.status.isOverspent }) {
            return ("\(row.categoryName) over budget", -row.availableCents)
        }
        if let launch = app.bootstrap, plan.month == launch.month, let due = launch.bills.dueSoon.first {
            let when = HumanDate.label(due.dueDate, today: launch.today, timezone: app.timezone)
            return ("\(due.bill.name) · \(when)", due.amountCents)
        }
        if plan.underfundedCents > 0 { return ("Still needed for targets", plan.underfundedCents) }
        return ("All money assigned", nil)
    }

    var body: some View {
        // From XL text the pill would squeeze the words into a narrow column, so it moves under them.
        let layout = typeSize >= .xLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.cardInner))
            : AnyLayout(HStackLayout(alignment: .center, spacing: Theme.Spacing.cardInner))
        layout {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                let status = headline
                Eyebrow(status.label, tint: over ? Tokens.mutedForeground : Tokens.panelMuted)
                if let cents = status.cents {
                    MoneyFigure(minor: cents, size: .header, signed: true,
                                tint: over ? Tokens.destructive : Tokens.panelForeground,
                                minorTint: over ? Tokens.mutedForeground : Tokens.panelMuted)
                }
                if plan.readyToAssign == 0 && status.cents != nil {
                    Text("All money assigned").font(.caption).foregroundStyle(Tokens.panelMuted)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("plan.readyToAssign")
            if typeSize < .xLarge { Spacer(minLength: Theme.Spacing.grid) }
            assignButton
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Theme.Spacing.gutter)
        .background(over ? Tokens.moneyOutSoft : Tokens.panel, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private var assignButton: some View {
        Button { choosing = true } label: {
            Label("Assign", systemImage: "bolt.fill")
                .labelStyle(.titleAndIcon)
                .font(Theme.Typography.bodyEmphasis)
                .lineLimit(1)
                .fixedSize()
                .foregroundStyle(over ? Tokens.foreground : Tokens.panel)
                .padding(.horizontal, Theme.Spacing.gutter)
                .frame(minHeight: 44)
                .background(over ? Tokens.card : Tokens.panelForeground, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(model.writing)
        .accessibilityIdentifier("plan.autoAssign")
        .sheet(isPresented: $choosing) {
            AssignSheet(model: model, month: plan.month)
        }
    }
}

private struct AssignSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var preview: AutoAssignPreview?
    let model: PlanModel
    let month: String

    var body: some View {
        NavigationStack {
            Group {
                if let preview {
                    List {
                        Section {
                            NavigationLink("Plan this payday") {
                                List { PlanReview(model: model, month: month, scenario: .payday) }
                                    .navigationTitle("Payday")
                            }
                            .accessibilityIdentifier("plan.payday")
                        } footer: {
                            Text("Check which bills and targets your money can cover before assigning it.")
                        }
                        Section("Change in assigned money") {
                            ForEach(AutoAssignStrategy.allCases, id: \.self) { strategy in
                                if let delta = preview.deltaCents(for: strategy) {
                                    Button {
                                        dismiss()
                                        Task { await model.write(app.client) { try await $0.autoAssign(month: month, strategy: strategy) } }
                                    } label: {
                                        LabeledContent(PlanWording.strategyLabel(strategy), value: app.money.formatSigned(delta))
                                    }
                                    .disabled(delta == 0 || model.writing)
                                }
                            }
                        }
                    }
                } else {
                    ProgressView("Checking assignments…")
                }
            }
            .onChange(of: model.writeCount) { dismiss() }
            .navigationTitle("Assign · \(BudgetMonth.title(month))")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } } }
            .task(id: month) {
                do {
                    let next = try await app.client.autoAssignPreview(month: month)
                    if !Task.isCancelled { preview = next }
                } catch {
                    guard !Task.isCancelled else { return }
                    dismiss()
                    model.error = AppModel.message(for: error)
                }
            }
        }
    }
}

private struct PlanRow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var typeSize
    let category: BudgetCategoryPlan
    let open: () -> Void

    /// How spending stands against the month's budget, or the target's state when nothing is budgeted or spent.
    private var subtitle: String? {
        let wording = PlanWording(money: app.money)
        return wording.spendLine(category) ?? wording.categoryNote(category)
    }

    var body: some View {
        Button(action: open) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
                : AnyLayout(HStackLayout(spacing: Theme.Spacing.cardInner))
            layout {
                if !typeSize.isAccessibilitySize { CategoryIcon(name: category.isCreditCardPayment ? "card" : category.categoryName) }
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    Text(category.categoryName).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                    if let subtitle {
                        Text(subtitle).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    }
                    SpendBar(spend: category.spend)
                }
                .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
                AvailablePill(category: category)
            }
            .frame(minHeight: Theme.Spacing.rowMinHeight)

            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens assign, move and target")
        .accessibilityIdentifier("plan.row.\(category.categoryName)")
    }
}
