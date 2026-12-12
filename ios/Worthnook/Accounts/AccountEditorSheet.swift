import SwiftUI
import WorthnookKit

/// Adds, edits or archives one account. A card carries its statement and payment days, which drive the card's bill reminder.
struct AccountEditorSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let account: Account?
    @State private var name = ""
    @State private var kind: AccountKind = .savings
    @State private var last4 = ""
    @State private var opening = ""
    @State private var openingNegative = false
    @State private var statementDay: Int?
    @State private var paymentDueDay: Int?
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name, such as HDFC Savings", text: $name)
                        .accessibilityIdentifier("account.name")
                    Picker("Kind", selection: $kind) {
                        ForEach(AccountKind.allCases) { Label($0.label, systemImage: $0.symbol).tag($0) }
                    }
                    if kind != .cash {
                        TextField("Last 4 digits", text: $last4)
                            .keyboardType(.numberPad)
                            .onChange(of: last4) { _, value in
                                let digits = String(value.filter(\.isNumber).prefix(4))
                                if digits != value { last4 = digits }
                            }
                    }
                }
                .listRowBackground(Tokens.card)

                Section {
                    HStack {
                        Text(kind == .creditCard ? "Owed at start" : "Opening balance")
                        Spacer()
                        TextField(app.money.format(0), text: $opening)
                            .keyboardType(app.money.minorDigits > 0 ? .decimalPad : .numberPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                    }
                    if kind != .creditCard { Toggle("Overdrawn", isOn: $openingNegative) }
                } footer: {
                    Text(kind == .creditCard ? "What the card owed when you started tracking it."
                         : "What the account held when you started tracking it.")
                }
                .listRowBackground(Tokens.card)

                if kind == .creditCard {
                    Section {
                        dayPicker("Statement day", selection: $statementDay)
                        dayPicker("Payment due day", selection: $paymentDueDay)
                    } footer: {
                        Text("With a due day, Bills reminds you before each payment the card owes.")
                    }
                    .listRowBackground(Tokens.card)
                }

                if let error {
                    Section { Text(error).foregroundStyle(Tokens.destructive) }.listRowBackground(Tokens.card)
                }
                if let account {
                    Section {
                        Button(account.archived ? "Unarchive account" : "Archive account") { Task { await archive(!account.archived) } }
                            .accessibilityIdentifier("account.archive")
                    } footer: {
                        Text(account.archived ? "It comes back to Log and Activity filters." : "Its history stays; it leaves Log, filters and launch figures.")
                    }
                    .listRowBackground(Tokens.card)
                }
            }
            .scrollContentBackground(.hidden)
            .background { DesignBackdrop() }
            .navigationTitle(account == nil ? "New account" : "Edit account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(saving || draft == nil)
                        .accessibilityIdentifier("account.save")
                }
            }
        }
        .onAppear(perform: fill)
    }

    private func dayPicker(_ title: String, selection: Binding<Int?>) -> some View {
        Picker(title, selection: selection) {
            Text("Not set").tag(Int?.none)
            ForEach(1...31, id: \.self) { Text(PlanWording.ordinal($0)).tag(Int?.some($0)) }
        }
    }

    private var draft: AccountDraft? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let magnitude: Int
        if opening.trimmingCharacters(in: .whitespaces).isEmpty { magnitude = 0 }
        else if let parsed = app.money.minorUnits(fromMajor: opening) { magnitude = parsed }
        else { return nil }
        // A card's opening figure is what it owed, stored as a negative balance.
        let signed = kind == .creditCard || openingNegative ? -magnitude : magnitude
        return AccountDraft(name: trimmed, kind: kind, last4: kind == .cash || last4.isEmpty ? nil : last4, openingBalanceCents: signed,
                            statementDay: statementDay, paymentDueDay: paymentDueDay, archived: account?.archived ?? false)
    }

    private func fill() {
        guard let account else { return }
        name = account.name
        kind = account.kind
        last4 = account.last4 ?? ""
        opening = account.openingBalanceCents == 0 ? "" : app.money.editableMajor(account.openingBalanceCents)
        openingNegative = account.kind != .creditCard && account.openingBalanceCents < 0
        statementDay = account.statementDay
        paymentDueDay = account.paymentDueDay
    }

    private func save() async {
        guard let draft else { return }
        await write {
            if let account { _ = try await app.client.updateAccount(account.id, draft) } else { _ = try await app.client.createAccount(draft) }
        }
    }

    private func archive(_ archived: Bool) async {
        guard let account else { return }
        await write { _ = try await app.client.setAccountArchived(account.id, archived: archived) }
    }

    private func write(_ action: () async throws -> Void) async {
        guard !saving else { return }
        saving = true
        error = nil
        defer { saving = false }
        do {
            try await action()
            await app.changed()
            dismiss()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }
}
