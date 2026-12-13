import SwiftUI
import WorthnookKit

struct AccountReviewScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let account: Account
    @State private var review: AccountReview?
    @State private var statement = ""
    @State private var negative = false
    @State private var changes: Set<String> = []
    @State private var saving = false
    @State private var error: String?
    @State private var matched = false

    var body: some View {
        Form {
            if let error, review == nil {
                Section {
                    Text(error).foregroundStyle(Tokens.destructive)
                    Button("Refresh entries") { Task { await load() } }
                }
            }
            if let review {
                Section {
                    LabeledContent("Cleared", value: app.money.formatSigned(review.clearedBalanceCents))
                    LabeledContent("Statement balance") {
                        TextField("Amount", text: $statement)
                            .keyboardType(app.money.minorDigits == 0 ? .numberPad : .decimalPad)
                            .multilineTextAlignment(.trailing)
                            .accessibilityIdentifier("review.statement")
                    }
                    Toggle("Negative balance", isOn: $negative)
                } header: { Text(account.name) } footer: {
                    Text("Use the posted balance, excluding pending charges. Card debt is negative.")
                }
                Section("Pending and recently cleared") {
                    ForEach(review.entries) { entry in
                        let checked = entry.cleared != changes.contains(entry.id)
                        Button {
                            if !changes.insert(entry.id).inserted { changes.remove(entry.id) }
                        } label: {
                            HStack {
                                Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                                VStack(alignment: .leading) {
                                    Text(entry.name)
                                    Text(entry.date.rawValue).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text(app.money.formatSigned(entry.amountCents)).monospacedDigit()
                            }
                            .foregroundStyle(checked ? Tokens.primary : Tokens.foreground)
                        }
                        .accessibilityValue(checked ? "Cleared" : "Pending")
                    }
                }
            } else if error == nil { ProgressView("Checking account…") }
        }
        .scrollDismissesKeyboard(.interactively)
        .disabled(saving)
        .navigationTitle("Reconcile")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if let review {
                    Button(changes.isEmpty ? "Check" : "Save (\(changes.count))") {
                        Task { await submit(review) }
                    }
                    .disabled(saving || app.money.minorUnits(fromMajor: statement) == nil)
                }
            }
        }
        .task {
            negative = account.kind == .creditCard
            await load()
        }
        .alert("Balance matches", isPresented: $matched) { Button("Done") { dismiss() } }
        .alert("Couldn’t reconcile", isPresented: Binding(get: { error != nil && review != nil }, set: { if !$0 { error = nil } })) {
            Button("Review again", role: .cancel) { error = nil }
            Button("Refresh entries") { Task { await load() } }
        } message: { Text(error ?? "") }
    }

    private func load() async {
        changes.removeAll()
        review = nil
        error = nil
        do { review = try await app.client.accountReview(account.id) }
        catch { if !Task.isCancelled { self.error = AppModel.message(for: error) } }
    }

    private func submit(_ review: AccountReview) async {
        guard !saving, let cents = app.money.minorUnits(fromMajor: statement) else { return }
        saving = true
        defer { saving = false }
        do {
            try await app.client.reconcile(review, statementBalanceCents: negative ? -cents : cents, transactionIds: changes.sorted())
            await app.changed()
            matched = true
        } catch {
            self.error = AppModel.message(for: error)
        }
    }
}
