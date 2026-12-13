import SwiftUI
import WorthnookKit

extension BudgetCategoryPlan {
    /// The server also protects upcoming bills when it calculates a move.
    var canFundAnotherCategory: Bool { !isCreditCardPayment && availableCents > 0 }
}

/// Preview and Apply always carry the same immutable request and the server's revision.
struct PlanReview: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let model: PlanModel
    let month: String
    let scenario: PlanScenario
    @State private var preview: PlanPreview?
    @State private var error: String?

    private var purchase: Bool {
        if case .purchase = scenario { return true }
        return false
    }

    var body: some View {
        Group {
            if let error {
                Section {
                    Text(error).foregroundStyle(Tokens.destructive)
                    Button("Refresh preview") { self.preview = nil; self.error = nil }
                }
            } else if let preview {
                Section(purchase ? "Available after purchase" : "Available after funding") {
                    if case .purchase(_, _, _, let months) = scenario, months > 1, let total = preview.purchaseTotalCents {
                        LabeledContent("Cost for \(months) months", value: app.money.format(total))
                    }
                    if scenario == .payday || preview.readyBeforeCents != preview.readyAfterCents {
                        row("Ready to Assign", before: preview.readyBeforeCents, after: preview.readyAfterCents)
                    }
                    ForEach(preview.changes) { change in
                        VStack(alignment: .leading, spacing: 4) {
                            row(change.categoryName, before: change.beforeCents, after: change.afterCents)
                            if let delay = change.goalDelayDays, delay != 0, let pace = change.monthlyPaceCents {
                                Text("Goal about \(abs(delay)) days \(delay > 0 ? "later" : "earlier") at \(app.money.format(pace))/month.")
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                    if preview.shortCents > 0 {
                        LabeledContent("Still short", value: app.money.format(preview.shortCents))
                            .foregroundStyle(Tokens.destructive)
                    }
                    ForEach(preview.warnings, id: \.self) { text in
                        Text(text).foregroundStyle(Tokens.warning).font(.footnote)
                    }
                    if preview.changes.isEmpty && preview.warnings.isEmpty && preview.shortCents == 0 {
                        Text(scenario == .payday ? "Your bills and targets are covered." : "No changes needed.").foregroundStyle(.secondary)
                    }
                }
                if preview.canApply {
                    Section {
                        Button {
                            guard !model.writing else { return }
                            Task {
                                if await model.write(app.client, { try await $0.apply(scenario, reviewed: preview) }) {
                                    dismiss()
                                } else {
                                    error = model.error ?? "The plan changed. Review the latest figures."
                                    model.error = nil
                                }
                            }
                        } label: {
                            Text(purchase ? "Move money only" : "Apply changes").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glassProminent)
                        .disabled(model.writing)
                        .accessibilityIdentifier("plan.move.submit")
                    } footer: {
                        if purchase { Text("This moves money between categories. Log the purchase separately if you buy it.") }
                    }
                }
            } else {
                ProgressView("Checking the plan…")
                    .task {
                        do {
                            if scenario != .payday { try await Task.sleep(for: .milliseconds(220)) }
                            let result = try await app.client.preview(month: month, scenario: scenario)
                            if !Task.isCancelled { preview = result }
                        } catch {
                            if !Task.isCancelled { self.error = AppModel.message(for: error) }
                        }
                    }
            }
        }
    }

    private func row(_ name: String, before: Int, after: Int) -> some View {
        LabeledContent(name) {
            Text("\(app.money.formatSigned(before)) → \(app.money.formatSigned(after))")
                .monospacedDigit().foregroundStyle(after < 0 ? Tokens.destructive : Tokens.foreground)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("plan.review.\(name)")
    }
}

struct MoveMoneyView: View {
    enum Mode: String { case move = "Move money", cover = "Cover overspending", purchase = "What if I spend?" }
    @Environment(AppModel.self) private var app
    let model: PlanModel
    let plan: BudgetPlan
    let categoryId: String
    let mode: Mode
    @State private var amount = ""
    @State private var source: FundingSource = .suggested
    @State private var destination = ""
    @State private var months = 1
    @FocusState private var editing: Bool

    private var scenario: PlanScenario? {
        guard let cents = app.money.minorUnits(fromMajor: amount), cents > 0 else { return nil }
        switch mode {
        case .move:
            guard !destination.isEmpty else { return nil }
            return .cover(categoryId: destination, amountCents: cents, source: .category(categoryId))
        case .cover: return .cover(categoryId: categoryId, amountCents: cents, source: source)
        case .purchase: return .purchase(categoryId: categoryId, amountCents: cents, source: source, months: months)
        }
    }

    var body: some View {
        Form {
            Section {
                LabeledContent(mode == .move ? "From" : "Category", value: plan.category(categoryId)?.categoryName ?? "")
                LabeledContent("Amount") {
                    TextField(app.money.format(0), text: $amount)
                        .keyboardType(app.money.minorDigits > 0 ? .decimalPad : .numberPad)
                        .multilineTextAlignment(.trailing)
                        .monospacedDigit()
                        .focused($editing)
                        .accessibilityIdentifier("plan.move.amount")
                }
                if mode == .purchase {
                    Stepper(months == 1 ? "One purchase" : "Reserve \(months) months up front", value: $months, in: 1...12)
                }
                if mode == .move {
                    Picker("To", selection: $destination) {
                        Text("Choose category").tag("")
                        ForEach(others) { Text($0.categoryName).tag($0.categoryId) }
                    }
                } else {
                    Picker("Fund from", selection: $source) {
                        Text("Suggest a source").tag(FundingSource.suggested)
                        Text("Ready to Assign").tag(FundingSource.ready)
                        ForEach(others.filter(\.canFundAnotherCategory)) { Text($0.categoryName).tag(FundingSource.category($0.categoryId)) }
                    }
                }
            } footer: {
                if mode == .purchase { Text("Try a price. This preview won’t record an expense.") }
            }
            if let scenario {
                PlanReview(model: model, month: plan.month, scenario: scenario)
                    .id(scenario)
            } else if !amount.isEmpty, app.money.minorUnits(fromMajor: amount) ?? 0 <= 0 {
                Text("Enter an amount greater than zero.").foregroundStyle(Tokens.destructive)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .disabled(model.writing)
        .toolbar {
            if editing {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Review", systemImage: "keyboard.chevron.compact.down") { editing = false }
                }
            }
        }
        .navigationTitle(mode.rawValue)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            if mode == .cover, amount.isEmpty, let row = plan.category(categoryId), row.availableCents < 0 {
                amount = app.money.editableMajor(-row.availableCents)
            }
        }
    }

    private var others: [BudgetCategoryPlan] {
        plan.groups.flatMap(\.categories).filter { $0.categoryId != categoryId }
    }
}
