import SwiftUI
import WorthnookKit

struct CategorySheet: View {
    enum Page: Hashable { case move, cover, target }

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let model: PlanModel
    let route: PlanSheetRoute
    @State private var path: [Page]
    @State private var amount = ""
    @State private var detent: PresentationDetent

    init(model: PlanModel, route: PlanSheetRoute) {
        self.model = model
        self.route = route
        switch route.start {
        case .detail: _path = State(initialValue: []); _detent = State(initialValue: .medium)
        case .move: _path = State(initialValue: [.move]); _detent = State(initialValue: .large)
        case .cover: _path = State(initialValue: [.cover]); _detent = State(initialValue: .large)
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
                            case .move: MoveMoneyView(model: model, plan: plan, categoryId: category.categoryId, mode: .move)
                            case .cover: MoveMoneyView(model: model, plan: plan, categoryId: category.categoryId, mode: .cover)
                            case .target: TargetEditor(model: model, month: plan.month, category: category, defaultDate: plan.period.endDate)
                            }
                        }
                } else {
                    EmptyStateView(symbol: "tag", title: "This category is not in the plan.")
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large], selection: $detent)
        .presentationDragIndicator(.visible)
    }

    private func detail(_ plan: BudgetPlan, _ category: BudgetCategoryPlan) -> some View {
        let wording = PlanWording(money: app.money)
        return ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    HStack(alignment: .firstTextBaseline) {
                        if let note = wording.categoryNote(category) {
                            Text(note).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                        } else {
                            Text(PlanWording.statusLabel(category.status)).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                        }
                        Spacer()
                        AvailablePill(category: category, large: true)
                    }
                    HStack {
                        PlanFigure(title: "Assigned", minor: category.assignedCents)
                        PlanFigure(title: "Activity", minor: category.activityCents)
                        PlanFigure(title: "Available", minor: category.availableCents)
                    }
                    .padding(.top, Theme.Spacing.grid * 2)
                }

                CardSurface { assignCard(plan, category) }

                HStack(spacing: Theme.Spacing.cardInner) {
                    Button { path.append(.move); detent = .large } label: {
                        Label("Move", systemImage: "arrow.left.arrow.right").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(SecondaryButtonStyle())
                    .accessibilityIdentifier("plan.sheet.move")
                    if category.status.isOverspent {
                        Button { path.append(.cover); detent = .large } label: {
                            Label("Cover", systemImage: "arrow.down.to.line").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(SecondaryButtonStyle())
                        .accessibilityIdentifier("plan.sheet.cover")
                    }
                }

                if !category.isCreditCardPayment {
                    CardSurface { targetCard(plan, category, wording: wording) }
                }
            }
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.bottom, Theme.Spacing.group)
        }
        .background(Tokens.background)
        .navigationTitle(category.categoryName)
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: category.assignedCents) { amount = "" }
    }

    private func assignCard(_ plan: BudgetPlan, _ category: BudgetCategoryPlan) -> some View {
        // Empty means the person has not typed yet: show the server's figure.
        let entered = amount.isEmpty ? nil : app.money.minorUnits(fromMajor: amount)
        return VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            HStack(alignment: .firstTextBaseline) {
                Text("Assigned this month").font(Theme.Typography.sectionHeader).foregroundStyle(Tokens.foreground)
                Spacer()
                Text(amount.isEmpty ? app.money.formatSigned(category.assignedCents) : entered.map(app.money.format) ?? "Not a valid amount")
                    .font(.title2.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(!amount.isEmpty && entered == nil ? Tokens.destructive : Tokens.foreground)
                    .accessibilityIdentifier("plan.sheet.assignAmount")
            }
            AmountPad(text: $amount)
            Button {
                guard let entered else { return }
                let month = plan.month, id = category.categoryId
                Task { await model.write(app.client) { try await $0.assignBudget(categoryId: id, month: month, assignedCents: entered) } }
            } label: {
                Text("Assign").frame(maxWidth: .infinity)
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(entered == nil || entered == category.assignedCents || model.writing)
            .accessibilityIdentifier("plan.sheet.assign")
        }
    }

    @ViewBuilder
    private func targetCard(_ plan: BudgetPlan, _ category: BudgetCategoryPlan, wording: PlanWording) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            HStack {
                Text("Target").font(Theme.Typography.sectionHeader).foregroundStyle(Tokens.foreground)
                Spacer()
                Button(category.target == nil ? "Create target" : "Edit") { path.append(.target); detent = .large }
                    .font(Theme.Typography.bodyEmphasis)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("plan.sheet.editTarget")
            }
            if let target = category.target {
                Text(wording.targetSentence(target))
                    .font(Theme.Typography.bodyCopy)
                    .foregroundStyle(Tokens.foreground)
                    .accessibilityIdentifier("plan.sheet.targetSentence")
                if let progress = category.targetProgress {
                    ProgressView(value: Double(progress.neededCents - progress.toGoCents), total: Double(max(progress.neededCents, 1)))
                        .tint(PlanStatusStyle.color(category))
                        .accessibilityLabel("Assigned towards this month's target")
                    LabeledContent("Needed this month", value: app.money.format(progress.neededCents))
                    LabeledContent("Assigned so far", value: app.money.format(category.assignedCents))
                    LabeledContent("To go", value: app.money.format(progress.toGoCents))
                        .fontWeight(.semibold)
                    if progress.expired {
                        Text("The target date has passed. Edit the target to set a new one.")
                            .font(Theme.Typography.helper).foregroundStyle(Tokens.mutedForeground)
                    }
                    if progress.toGoCents > 0 {
                        if plan.readyToAssign > 0 {
                            Button {
                                let month = plan.month, id = category.categoryId
                                Task { await model.write(app.client) { try await $0.autoAssign(month: month, strategy: .underfunded, categoryIds: [id]) } }
                            } label: {
                                Text("Assign \(app.money.format(progress.toGoCents)) to meet the target").frame(maxWidth: .infinity)
                            }
                            .buttonStyle(PrimaryButtonStyle())
                            .disabled(model.writing)
                            .accessibilityIdentifier("plan.sheet.meetTarget")
                        } else {
                            Text("Nothing is ready to assign. Move money from another category to meet the target.")
                                .font(Theme.Typography.helper).foregroundStyle(Tokens.mutedForeground)
                        }
                    }
                }
            } else {
                Text("No target. A target tells the plan what this category needs each month.")
                    .font(Theme.Typography.helper)
                    .foregroundStyle(Tokens.mutedForeground)
            }
        }
        .font(Theme.Typography.rowSubtitle)
    }
}
