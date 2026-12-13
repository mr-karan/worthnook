import SwiftUI
import WorthnookKit

/// Adds or edits one recurring bill. Amounts are typed as positive; a bill you pay is stored negative.
struct BillEditorSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let bill: Bill?
    @State private var income = false
    @State private var name = ""
    @State private var payee = ""
    @State private var amount = ""
    @State private var accountID = ""
    @State private var categoryID = ""
    @State private var cadence: BillCadence = .monthly
    @State private var nextDue: LedgerDate?
    @State private var autopay = false
    @State private var remindDays = 2
    @State private var active = true
    @State private var notes = ""
    @State private var saving = false
    @State private var confirmingDelete = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if bill == nil {
                        Picker("Type", selection: $income) {
                            Text("Bill").tag(false)
                            Text("Expected income").tag(true)
                        }
                        .onChange(of: income) { categoryID = ""; autopay = false }
                    }
                    TextField(income ? "Name, such as Salary" : "Name, such as Rent or Netflix", text: $name)
                        .accessibilityIdentifier("bill.name")
                    HStack {
                        Text("Amount")
                        Spacer()
                        TextField(app.money.format(0), text: $amount)
                            .keyboardType(app.money.minorDigits > 0 ? .decimalPad : .numberPad)
                            .multilineTextAlignment(.trailing)
                            .monospacedDigit()
                            .accessibilityIdentifier("bill.amount")
                    }
                    Picker("Repeats", selection: $cadence) {
                        ForEach(BillCadence.allCases) { Text($0.label).tag($0) }
                    }
                    HouseholdDatePicker(title: "Next due", date: $nextDue, timezone: app.timezone)
                } footer: {
                    if !amount.isEmpty && cents == nil { Text("Enter an amount greater than zero.").foregroundStyle(Tokens.destructive) }
                }
                .listRowBackground(Tokens.card)

                Section {
                    Picker(income ? "Deposit to" : "Paid from", selection: $accountID) {
                        ForEach(app.accounts) { Label($0.name, systemImage: $0.kind.symbol).tag($0.id) }
                    }
                    Picker("Envelope", selection: $categoryID) {
                        Text("None").tag("")
                        ForEach(app.groups.filter { $0.isIncome == income }) { group in
                            let members = app.categories.filter { $0.groupId == group.id }
                            if !members.isEmpty {
                                Section(group.name) { ForEach(members) { Text($0.name).tag($0.id) } }
                            }
                        }
                    }
                    TextField("Payee as it appears on the statement", text: $payee)
                } footer: {
                    Text(income ? "Expected income appears in Cash flow. Log it when it arrives." : "A matching account, payee and exact amount can settle a bill.")
                }
                .listRowBackground(Tokens.card)

                Section {
                    if !income { Toggle("Autopay", isOn: $autopay) }
                    Stepper(remindDays == 0 ? "Remind on the day" : "Remind \(remindDays) day\(remindDays == 1 ? "" : "s") before", value: $remindDays, in: 0...30)
                    if bill != nil { Toggle("Active", isOn: $active) }
                    TextField("Notes", text: $notes, axis: .vertical)
                }
                .listRowBackground(Tokens.card)

                if let error {
                    Section { Text(error).foregroundStyle(Tokens.destructive) }.listRowBackground(Tokens.card)
                }
                if bill != nil {
                    Section {
                        Button("Delete bill", role: .destructive) { confirmingDelete = true }
                            .accessibilityIdentifier("bill.delete")
                    } footer: {
                        Text("Payments already booked stay in Activity.")
                    }
                    .listRowBackground(Tokens.card)
                }
            }
            .scrollContentBackground(.hidden)
            .background { DesignBackdrop() }
            .navigationTitle(income ? "Expected income" : (bill == nil ? "New bill" : "Edit bill"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(saving || draft == nil)
                        .accessibilityIdentifier("bill.save")
                }
            }
            .confirmationDialog("Delete \(bill?.name ?? "this bill")?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { await delete() } }
            }
        }
        .onAppear(perform: fill)
    }

    private var cents: Int? { app.money.minorUnits(fromMajor: amount).flatMap { $0 > 0 ? $0 : nil } }

    private var draft: BillDraft? {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let cents, !accountID.isEmpty, let nextDue else { return nil }
        let payeeText = payee.trimmingCharacters(in: .whitespacesAndNewlines)
        let notesText = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        return BillDraft(name: trimmed, payeeName: payeeText.isEmpty ? nil : payeeText, accountId: accountID,
                         categoryId: categoryID.isEmpty ? nil : categoryID, amountCents: income ? cents : -cents, cadence: cadence,
                         nextDueDate: nextDue, autopay: autopay, remindDaysBefore: remindDays, active: active,
                         notes: notesText.isEmpty ? nil : notesText)
    }

    private func fill() {
        guard let bill else {
            accountID = app.accounts.first?.id ?? ""
            nextDue = app.today
            return
        }
        income = bill.amountCents > 0
        name = bill.name
        payee = bill.payeeName ?? ""
        amount = app.money.editableMajor(bill.amountCents)
        accountID = bill.accountId
        categoryID = bill.categoryId ?? ""
        cadence = bill.cadence
        nextDue = bill.nextDueDate
        autopay = bill.autopay
        remindDays = bill.remindDaysBefore
        active = bill.active
        notes = bill.notes ?? ""
    }

    private func save() async {
        guard let draft else { return }
        guard !saving else { return }
        saving = true
        error = nil
        defer { saving = false }
        do {
            if let bill { _ = try await app.client.updateBill(bill.id, draft) } else { _ = try await app.client.createBill(draft) }
            await app.changed()
            dismiss()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }

    private func delete() async {
        guard let bill else { return }
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            try await app.client.deleteBill(bill.id)
            await app.changed()
            dismiss()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }
}
