import SwiftUI
import WorthnookKit

struct CategorySheet: View {
    enum Page: Hashable { case assign, move, cover, target, purchase }

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let model: PlanModel
    let route: PlanSheetRoute
    @State private var path: [Page]
    @State private var editing: CategoryEditorRoute?

    init(model: PlanModel, route: PlanSheetRoute) {
        self.model = model
        self.route = route
        switch route.start {
        case .detail: _path = State(initialValue: [])
        case .move: _path = State(initialValue: [.move])
        case .cover: _path = State(initialValue: [.cover])
        }
    }

    private var category: BudgetCategoryPlan? { model.plan?.category(route.categoryId) }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let plan = model.plan, let category {
                    detail(plan, category)
                        .navigationDestination(for: Page.self) { page in
                            switch page {
                            case .assign: AssignView(model: model, month: plan.month, category: category)
                            case .move: MoveMoneyView(model: model, plan: plan, categoryId: category.categoryId, mode: .move)
                            case .cover: MoveMoneyView(model: model, plan: plan, categoryId: category.categoryId, mode: .cover)
                            case .purchase: MoveMoneyView(model: model, plan: plan, categoryId: category.categoryId, mode: .purchase)
                            case .target: TargetEditor(model: model, month: plan.month, category: category, defaultDate: plan.period.endDate)
                            }
                        }
                } else {
                    EmptyStateView(symbol: "tag", title: "This category is not in the plan.")
                }
            }
            .toolbar {
                if let category, !category.isCreditCardPayment,
                   let groupId = model.plan?.groups.first(where: { $0.categories.contains { $0.categoryId == category.categoryId } })?.groupId {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Edit category", systemImage: "pencil") {
                            editing = CategoryEditorRoute(kind: .editCategory(id: category.categoryId, name: category.categoryName, groupId: groupId))
                        }
                        .accessibilityIdentifier("plan.sheet.editCategory")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                }
            }
            .sheet(item: $editing, onDismiss: { if model.plan?.category(route.categoryId) == nil { dismiss() } }) { route in
                CategoryEditorSheet(route: route)
            }
        }
        // One height: a sheet that grows while a page pushes moves everything twice.
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        // Plan's own alert sits under this sheet and cannot show while it is open.
        .alert("Plan not changed", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
            Button("OK", role: .cancel) { model.error = nil }
        } message: { Text(model.error ?? "") }
    }

    private func open(_ page: Page) {
        path.append(page)
    }

    private func detail(_ plan: BudgetPlan, _ category: BudgetCategoryPlan) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                header(category)
                if !category.isCreditCardPayment {
                    Button("What if I spend?", systemImage: "basket") { open(.purchase) }
                        .buttonStyle(.glass)
                        .accessibilityIdentifier("plan.sheet.purchase")
                }
                thisMonth(category)
                if !category.isCreditCardPayment { target(plan, category) }
                actions(category)
                if plan.month == app.bootstrap?.month && !category.isCreditCardPayment {
                    ShoppingButton(categoryId: category.categoryId)
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.cardInner)
            .padding(.bottom, Theme.Spacing.group)
        }
        .background(Tokens.background)
        // The name sits in the header; the title stays for the back button on pushed pages.
        .navigationTitle(category.categoryName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(removing: .title)
    }

    // MARK: Header

    private func header(_ category: BudgetCategoryPlan) -> some View {
        let over = category.availableCents < 0
        return VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
            Text(category.categoryName)
                .font(Theme.Typography.heroCaption)
                .foregroundStyle(Tokens.mutedForeground)
                .fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                // A negative Available reads as an amount over, so the sign is in the words.
                MoneyFigure(minor: over ? -category.availableCents : category.availableCents, size: .header)
                Text(availableCaption(category))
                    .font(Theme.Typography.heroCaption)
                    .foregroundStyle(over ? StatusTone(category).ink : Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("plan.sheet.available")
            if let line = PlanWording(money: app.money).spendLine(category) {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                    SpendBar(spend: category.spend)
                    Text(line)
                        .font(Theme.Typography.rowSubtitle)
                        .foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, Theme.Spacing.grid)
            }
        }
    }

    private func availableCaption(_ category: BudgetCategoryPlan) -> String {
        let over = category.availableCents < 0
        if category.isCreditCardPayment { return over ? "short for the card bill" : "set aside for the card bill" }
        if !over { return "left to spend this month" }
        return category.status == .overspentCard ? "over on card this month" : "over this month"
    }

    // MARK: This month

    private func thisMonth(_ category: BudgetCategoryPlan) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            blockTitle("This month")
            Button { open(.assign) } label: {
                SummaryRow("Assigned", chevron: true) { RowFigure(app.money.format(category.assignedCents)) }
            }
            .buttonStyle(.plain)
            .accessibilityHint("Changes the amount assigned this month")
            .accessibilityIdentifier("plan.sheet.assignAmount")
            if category.isCreditCardPayment {
                SummaryRow("Activity") { RowFigure(app.money.format(category.activityCents)) }
            } else {
                SummaryRow("Spent") { RowFigure(app.money.format(category.spendingCents)) }
            }
        }
    }

    // MARK: Target

    private func target(_ plan: BudgetPlan, _ category: BudgetCategoryPlan) -> some View {
        let wording = PlanWording(money: app.money)
        let progress = category.targetProgress
        return VStack(alignment: .leading, spacing: 0) {
            blockTitle("Target")
            Button { open(.target) } label: {
                if let target = category.target {
                    SummaryRow(wording.targetSentence(target), subtitle: targetDetail(progress), chevron: true) {
                        StatusPill(text: PlanWording.statusLabel(category.status), tone: StatusTone(category))
                    }
                } else {
                    SummaryRow("No target", subtitle: "Tell the plan what this category needs.", chevron: true) {
                        Text("Set a target").font(Theme.Typography.rowAmount).foregroundStyle(Tokens.primary)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("plan.sheet.editTarget")
            if let progress, progress.toGoCents > 0 {
                if plan.readyToAssign > 0 {
                    Button {
                        let month = plan.month, id = category.categoryId
                        Task { await model.write(app.client) { try await $0.autoAssign(month: month, strategy: .underfunded, categoryIds: [id]) } }
                    } label: {
                        Text("Assign \(app.money.format(progress.toGoCents)) to meet the target").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(model.writing)
                    .padding(.top, Theme.Spacing.cardInner)
                    .accessibilityIdentifier("plan.sheet.meetTarget")
                } else {
                    Text("Nothing is ready to assign. Move money from another category to meet the target.")
                        .font(Theme.Typography.helper)
                        .foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, Theme.Spacing.cardInner)
                }
            }
        }
    }

    private func targetDetail(_ progress: TargetProgress?) -> String? {
        guard let progress else { return nil }
        if progress.expired { return "The target date has passed. Edit the target to set a new one." }
        guard progress.toGoCents > 0 else { return nil }
        return "\(app.money.format(progress.toGoCents)) to go of \(app.money.format(progress.neededCents)) needed this month"
    }

    // MARK: Actions

    private func actions(_ category: BudgetCategoryPlan) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Theme.Spacing.cardInner))
            : AnyLayout(HStackLayout(spacing: Theme.Spacing.cardInner))
        return layout {
            if category.status.isOverspent {
                Button { open(.cover) } label: {
                    Label("Cover", systemImage: "arrow.down.to.line").frame(maxWidth: .infinity)
                }
                .buttonStyle(SecondaryButtonStyle())
                .accessibilityIdentifier("plan.sheet.cover")
            }
            if category.canFundAnotherCategory {
                Button { open(.move) } label: {
                    Label("Move money", systemImage: "arrow.left.arrow.right").frame(maxWidth: .infinity)
                }
                .buttonStyle(SecondaryButtonStyle())
                .accessibilityIdentifier("plan.sheet.move")
            }
        }
    }

    private func blockTitle(_ title: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Eyebrow(title)
                .accessibilityAddTraits(.isHeader)
                .padding(.bottom, Theme.Spacing.grid * 2)
            Rule()
        }
    }
}

/// Typing replaces the server's figure; the plan the write returns is the only new state.
private struct AssignView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let model: PlanModel
    let month: String
    let category: BudgetCategoryPlan
    @State private var amount = ""

    // Empty means the person has not typed yet.
    private var entered: Int? { amount.isEmpty ? nil : app.money.minorUnits(fromMajor: amount) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    Text(amount.isEmpty ? app.money.format(category.assignedCents) : entered.map(app.money.format) ?? "Not a valid amount")
                        .font(Theme.Typography.heroFigure)
                        .monospacedDigit()
                        .foregroundStyle(!amount.isEmpty && entered == nil ? Tokens.destructive : Tokens.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("plan.assign.amount")
                    Text("Assigned to \(category.categoryName) this month")
                        .font(Theme.Typography.heroCaption)
                        .foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                }
                AmountPad(text: $amount)
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.top, Theme.Spacing.cardInner)
        }
        .background(Tokens.background)
        .navigationTitle("Assign")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            Button(action: submit) {
                Text("Assign").frame(maxWidth: .infinity)
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(entered == nil || entered == category.assignedCents || model.writing)
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.bottom, Theme.Spacing.grid * 2)
            .accessibilityIdentifier("plan.sheet.assign")
        }
    }

    private func submit() {
        guard let entered else { return }
        let month = month, id = category.categoryId
        Task {
            if await model.write(app.client, { try await $0.assignBudget(categoryId: id, month: month, assignedCents: entered) }) {
                dismiss()
            }
        }
    }
}
