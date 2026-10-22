import SwiftUI
import WorthnookKit

struct MoveMoneyView: View {
    enum Mode { case move, cover }
    /// The other side of the move. `readyToAssign` is only a source.
    enum Counterpart: Hashable { case readyToAssign, category(String) }

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let model: PlanModel
    let plan: BudgetPlan
    let categoryId: String
    let mode: Mode
    @State private var amount = ""
    @State private var counterpart: Counterpart?

    private var category: BudgetCategoryPlan? { model.plan?.category(categoryId) }
    private var entered: Int? { app.money.minorUnits(fromMajor: amount) }

    var body: some View {
        Form {
            Section {
                HStack {
                    Text("Amount").foregroundStyle(Tokens.foreground)
                    Spacer()
                    Text(amount.isEmpty ? app.money.format(0) : entered.map(app.money.format) ?? "Not a valid amount")
                        .font(Theme.Typography.heroFigure)
                        .monospacedDigit()
                        .foregroundStyle(entered == nil && !amount.isEmpty ? Tokens.destructive : Tokens.foreground)
                }
                AmountPad(text: $amount)
                    .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
            } footer: {
                if let category {
                    Text("\(category.categoryName) has \(app.money.formatSigned(category.availableCents)) available.")
                }
            }
            .listRowBackground(Tokens.card)

            Section(mode == .move ? "To" : "From") {
                if mode == .cover {
                    choice(.readyToAssign, title: "Ready to Assign", minor: (model.plan ?? plan).readyToAssign)
                }
                ForEach((model.plan ?? plan).groups) { group in
                    ForEach(group.categories.filter { $0.categoryId != categoryId }) { other in
                        choice(.category(other.categoryId), title: other.categoryName, minor: other.availableCents)
                    }
                }
            }
            .listRowBackground(Tokens.card)
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.background)
        .navigationTitle(mode == .move ? "Move money" : "Cover overspending")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            Button(action: submit) {
                Text(mode == .move ? "Move" : "Cover").frame(maxWidth: .infinity)
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(entered == nil || entered == 0 || counterpart == nil || model.writing)
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.bottom, Theme.Spacing.grid * 2)
            .accessibilityIdentifier("plan.move.submit")
        }
        .onAppear {
            if mode == .cover, let category, category.availableCents < 0 {
                amount = app.money.editableMajor(-category.availableCents)
            }
        }
    }

    private func choice(_ value: Counterpart, title: String, minor: Int) -> some View {
        Button { counterpart = value } label: {
            HStack {
                Image(systemName: counterpart == value ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(counterpart == value ? Tokens.primary : Tokens.mutedForeground)
                    .accessibilityHidden(true)
                Text(title).foregroundStyle(Tokens.foreground)
                Spacer()
                Text(app.money.formatSigned(minor)).monospacedDigit().foregroundStyle(Tokens.mutedForeground)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(counterpart == value ? [.isSelected] : [])
    }

    private func submit() {
        guard let entered, entered > 0, let counterpart else { return }
        let month = plan.month, id = categoryId
        let from: String?, to: String
        switch (mode, counterpart) {
        case (.move, .category(let other)): from = id; to = other
        case (.cover, .category(let other)): from = other; to = id
        case (.cover, .readyToAssign): from = nil; to = id
        case (.move, .readyToAssign): return
        }
        Task {
            if await model.write(app.client, { try await $0.moveBudget(month: month, fromCategoryId: from, toCategoryId: to, amountCents: entered) }) {
                dismiss()
            }
        }
    }
}
