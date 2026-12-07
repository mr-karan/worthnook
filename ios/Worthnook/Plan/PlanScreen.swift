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
    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppModel.self) private var app
    @Binding var openCategory: String?
    @State private var model = PlanModel()
    @State private var filter: PlanFilter = .all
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
                .task(id: LoadKey(month: model.requestedMonth, revision: app.revision)) { await model.load(app.client) }
                .refreshable { await model.load(app.client) }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { Task { await model.load(app.client) } }
                }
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
                                     retry: { Task { await model.load(app.client) } },
                                     changeServer: { showingSettings = true })
                } else {
                    EmptyStateView(symbol: "exclamationmark.triangle", title: failure.message,
                                   action: { Task { await model.load(app.client) } })
                }
            }
        case .loaded(let plan, _, _):
            planList(plan)
        }
    }

    private func planList(_ plan: BudgetPlan) -> some View {
        let groups = plan.groups.compactMap { group -> (BudgetGroupPlan, [BudgetCategoryPlan])? in
            let rows = group.categories.filter(filter.includes)
            return rows.isEmpty ? nil : (group, rows)
        }
        return List {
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
                EmptyStateView(symbol: filter == .overspent ? "checkmark.circle" : "target",
                               title: filter == .overspent ? "No category is overspent." : "No target needs money.")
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
                                Button("Move", systemImage: "arrow.left.arrow.right") {
                                    route = PlanSheetRoute(categoryId: category.categoryId, start: .move)
                                }
                                .tint(Tokens.primary)
                            }
                    }
                } header: {
                    ListSectionHeader(title: group.groupName, detail: app.money.formatSigned(group.totals.availableCents))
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
            if filter == .all {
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
        .scrollEdgeEffectHidden(true, for: .top)
        // A new filter is a new list from the top, so rows never slide or reflow under the finger.
        .id(filter)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            if let plan = model.plan {
                ReadyToAssignCapsule(plan: plan, model: model)
            }
            HStack(spacing: Theme.Spacing.grid * 2) {
                ForEach(PlanFilter.allCases) { option in
                    filterChip(option)
                }
                Spacer(minLength: 0)
            }
            // The chips' 44 pt targets reach into the spacing around them, so the header keeps its height.
            .padding(.vertical, -6.5)
            // The pills are unlabelled figures, so the list says once what they are.
            HStack {
                Eyebrow("Category")
                Spacer(minLength: Theme.Spacing.grid)
                Eyebrow("Left to spend")
            }
            .accessibilityHidden(true)
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.bottom, Theme.Spacing.cardInner)
        .background(Tokens.background)
        .overlay(alignment: .bottom) { Rule() }
    }

    private func filterChip(_ option: PlanFilter) -> some View {
        let count = model.plan.map { plan in plan.groups.flatMap(\.categories).filter(option.includes).count }
        let title = count.map(option.title) ?? PlanFilter.all.title(0)
        let selected = filter == option
        return Chip(title: title, selected: selected) { filter = option }
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("plan.filter.\(option.rawValue)")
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
                .disabled(model.plan == nil)
            Button("Next month", systemImage: "chevron.right") { model.step(by: 1); monthHaptic += 1 }
                .disabled(model.plan == nil)
        }
    }
}

private struct ReadyToAssignCapsule: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var typeSize
    let plan: BudgetPlan
    let model: PlanModel

    /// Over-assigned money is a status, so it takes the soft over fill; otherwise the lead figure sits in the teal panel.
    private var over: Bool { plan.readyToAssign < 0 }

    var body: some View {
        // From XL text the pill would squeeze the words into a narrow column, so it moves under them.
        let layout = typeSize >= .xLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.cardInner))
            : AnyLayout(HStackLayout(alignment: .bottom, spacing: Theme.Spacing.cardInner))
        layout {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                Eyebrow(plan.readyToAssign < 0 ? "Assigned more than you have"
                        : plan.readyToAssign == 0 ? "All money assigned" : "Ready to Assign",
                        tint: over ? Tokens.mutedForeground : Tokens.panelMuted)
                MoneyFigure(minor: plan.readyToAssign, size: .header, signed: true,
                            tint: over ? Tokens.destructive : Tokens.panelForeground,
                            minorTint: over ? Tokens.mutedForeground : Tokens.panelMuted)
                Text(plan.readyToAssign < 0 ? "Take money back from a category to cover it."
                     : plan.readyToAssign == 0 ? "Every category has the money you gave it."
                     : "Money with no job yet. Give it to the categories below.")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(over ? Tokens.mutedForeground : Tokens.panelMuted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("plan.readyToAssign")
            if typeSize < .xLarge { Spacer(minLength: Theme.Spacing.grid) }
            autoAssignMenu
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Theme.Spacing.gutter)
        .background(over ? Tokens.moneyOutSoft : Tokens.panel, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private var autoAssignMenu: some View {
        Menu {
            Section("Change this month's plan") {
                strategyButton(.underfunded)
            }
            Section {
                ForEach([AutoAssignStrategy.assignedLastMonth, .spentLastMonth, .averageAssigned, .averageSpent], id: \.self, content: strategyButton)
            }
            Section {
                ForEach([AutoAssignStrategy.resetAvailable, .resetAssigned], id: \.self, content: strategyButton)
            }
        } label: {
            // A pill in the panel's own ink, as the web draws its panel action.
            Label("Auto-Assign", systemImage: "bolt")
                .font(Theme.Typography.bodyEmphasis)
                .lineLimit(1)
                .fixedSize()
                .foregroundStyle(over ? Tokens.foreground : Tokens.panel)
                .padding(.horizontal, Theme.Spacing.gutter)
                .frame(minHeight: 44)
                .background(over ? Tokens.card : Tokens.panelForeground, in: Capsule())
        }
        .disabled(model.writing)
        .accessibilityIdentifier("plan.autoAssign")
    }

    private func strategyButton(_ strategy: AutoAssignStrategy) -> some View {
        let delta = model.preview?.deltaCents(for: strategy)
        return Button {
            let month = plan.month
            Task { await model.write(app.client) { try await $0.autoAssign(month: month, strategy: strategy) } }
        } label: {
            Text(PlanWording.strategyLabel(strategy))
            Text(delta.map(app.money.formatSigned) ?? "Loading preview")
        }
        .disabled(delta == nil || delta == 0)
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
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: Theme.Spacing.grid) {
                        if category.isCreditCardPayment {
                            Image(systemName: "creditcard").foregroundStyle(Tokens.mutedForeground)
                                .accessibilityLabel("Card payment")
                        }
                        Text(category.categoryName).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                    }
                    if let subtitle {
                        Text(subtitle).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    }
                }
                .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
                AvailablePill(category: category)
            }
            .frame(minHeight: Theme.Spacing.rowMinHeight)
            .padding(.bottom, (category.spend?.state ?? SpendProgress.State.none) == SpendProgress.State.none ? 0 : Theme.Spacing.grid)
            .overlay(alignment: .bottom) { SpendBar(spend: category.spend) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens assign, move and target")
        .accessibilityIdentifier("plan.row.\(category.categoryName)")
    }
}
