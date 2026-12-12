import SwiftUI
import WorthnookKit

/// Edits one stored row. Choosing a category teaches the server's payee memory, so the next Quick Log for this payee
/// arrives categorised. A transfer leg edits only its amount, date and notes; the server keeps both legs in step.
struct TransactionEditorSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let row: WorthnookKit.Transaction
    @State private var fields: TransactionFields
    @State private var saving = false
    @State private var confirmingDelete = false
    @State private var error: String?

    init(row: WorthnookKit.Transaction, money: MoneyFormatter) {
        self.row = row
        _fields = State(initialValue: TransactionFields(row, money: money))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                    if row.origin == .recurrence {
                        Label("Booked from a bill.", systemImage: "calendar.badge.clock")
                            .font(Theme.Typography.rowSubtitle)
                            .foregroundStyle(Tokens.mutedForeground)
                    }
                    CardSurface { TransactionForm(fields: $fields, editing: true) }
                        .disabled(saving)
                    if let error {
                        Text(error).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.destructive)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Button(role: .destructive) { confirmingDelete = true } label: {
                        Label(row.isTransfer ? "Delete both legs" : "Delete transaction", systemImage: "trash").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(SecondaryButtonStyle())
                    .foregroundStyle(Tokens.destructive)
                    .accessibilityIdentifier("edit.delete")
                }
                .padding(Theme.Spacing.gutter)
            }
            .background { DesignBackdrop() }
            .navigationTitle(row.isTransfer ? "Transfer" : "Transaction")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(saving || patch == nil)
                        .accessibilityIdentifier("edit.save")
                }
            }
            .confirmationDialog("Delete this transaction?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { await delete() } }
            } message: {
                Text(row.isTransfer ? "Both legs of the transfer are removed." : "The row is removed from the ledger.")
            }
        }
    }

    /// Only the fields that changed; nil when nothing did or a field does not parse.
    private var patch: TransactionPatch? {
        guard let cents = fields.signedCents(app.money), let date = fields.date, !fields.accountID.isEmpty else { return nil }
        var patch = TransactionPatch()
        var changed = false
        // A transfer leg keeps its direction; only its size changes.
        let amount = row.isTransfer ? (row.amountCents < 0 ? -abs(cents) : abs(cents)) : cents
        if amount != row.amountCents { patch.amountCents = amount; changed = true }
        if date != row.date { patch.date = date; changed = true }
        if fields.notes != (row.notes ?? "") { patch.notes = Edit(fields.notes.isEmpty ? nil : fields.notes); changed = true }
        if !row.isTransfer {
            if fields.accountID != row.accountId { patch.accountId = fields.accountID; changed = true }
            let payee = fields.payee.trimmingCharacters(in: .whitespacesAndNewlines)
            if payee != (row.payeeName ?? "") { patch.payeeName = Edit(payee.isEmpty ? nil : payee); changed = true }
            if fields.categoryID != (row.categoryId ?? "") { patch.categoryId = Edit(fields.categoryID.isEmpty ? nil : fields.categoryID); changed = true }
        }
        return changed ? patch : nil
    }

    private func save() async {
        guard let patch else { return }
        guard !saving else { return }
        saving = true
        error = nil
        defer { saving = false }
        do {
            _ = try await app.client.updateTransaction(row.id, patch)
            await app.changed()
            dismiss()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }

    private func delete() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            try await app.client.deleteTransaction(row.id)
            await app.changed()
            dismiss()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }
}
