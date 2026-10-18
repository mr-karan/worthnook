import SwiftUI
import WorthnookKit

enum TransactionFlow: String, CaseIterable, Identifiable {
    case expense = "Money out", income = "Money in", transfer = "Transfer"
    var id: String { rawValue }
}

struct TransactionForm: View {
    enum Mode { case create, edit, capture }
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var typeSize
    let mode: Mode
    @Binding var amount: String
    @Binding var flow: TransactionFlow
    @Binding var payee: String
    @Binding var accountID: String
    @Binding var destinationID: String
    @Binding var categoryID: String
    @Binding var date: String
    @Binding var notes: String
    let accounts: [Account]
    let categories: [WorthnookKit.Category]
    var payees: [Payee] = []
    var confidence: ConfidenceLevel?
    var editable: Set<String>?
    @State private var showingNotes = false
    @FocusState private var focusedField: Field?
    private enum Field: Hashable { case amount, payee, notes }

    private func allows(_ field: String) -> Bool { editable?.contains(field) ?? true }

    private func identifier(_ field: String) -> String {
        switch mode {
        case .create: "log.\(field)"
        case .edit: "edit.\(field)"
        case .capture: "bankMessage.\(field)"
        }
    }

    private var flowPicker: some View {
        Picker("Type", selection: $flow) {
            ForEach(TransactionFlow.allCases.filter { mode == .create || $0 != .transfer }) {
                Text($0.rawValue).tag($0)
            }
        }
        .accessibilityLabel("Transaction type")
        .sensoryFeedback(.selection, trigger: flow)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                Text("Amount · \(app.money.currencyCode)")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                TextField("Amount", text: $amount)
                    .font(.system(.largeTitle, design: .rounded, weight: .semibold))
                    .monospacedDigit()
                    .keyboardType(.decimalPad)
                    .focused($focusedField, equals: .amount)
                    .frame(minHeight: 52)
                    .accessibilityIdentifier(identifier("amount"))
                    .accessibilityLabel("Amount in \(app.household?.currencyCode ?? "household currency")")
                    .disabled(!allows("amountCents"))
                if let confidence { ConfidencePill(level: confidence) }
            }
            .padding(.bottom, Theme.Spacing.cardInner)
            if confidence == .low {
                Text("Check the amount").font(Theme.Typography.helper).foregroundStyle(Tokens.warning)
            }
            if !amount.isEmpty && (app.money.minorUnits(fromMajor: amount) ?? 0) <= 0 {
                Text("Enter a positive amount in \(app.money.currencyCode).")
                    .foregroundStyle(Tokens.destructive).accessibilityIdentifier("log.amountError")
            }
            Group {
                if typeSize.isAccessibilitySize {
                    flowPicker.pickerStyle(.menu)
                } else {
                    flowPicker.pickerStyle(.segmented)
                }
            }
            .disabled(!allows("amountCents"))
            LogFormField(title: "Payee", symbol: "person.crop.circle") {
                TextField("Who was it?", text: $payee).accessibilityIdentifier(identifier("payee"))
                    .focused($focusedField, equals: .payee)
            }
            .disabled(!allows("payeeName"))
            let matches = !allows("payeeName") ? [] : payees.filter { payee.isEmpty || $0.name.localizedCaseInsensitiveContains(payee) }.prefix(5)
            if !matches.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(matches) { suggestion in
                            Chip(title: suggestion.name, selected: payee == suggestion.name) { payee = suggestion.name }
                        }
                    }
                }.scrollIndicators(.hidden).accessibilityLabel("Known payees")
            }
            LogFormField(title: "Account", symbol: "building.columns") {
                Picker("Account", selection: $accountID) {
                    Text("Choose account").tag("")
                    ForEach(accounts) { Text($0.name).tag($0.id) }
                }.labelsHidden().accessibilityIdentifier(identifier("account"))
            }
            .disabled(!allows("accountId"))
            if flow == .transfer {
                LogFormField(title: "To account", symbol: "arrow.left.arrow.right") {
                    Picker("To account", selection: $destinationID) {
                        Text("Choose account").tag("")
                        ForEach(accounts) { Text($0.name).tag($0.id) }
                    }.labelsHidden()
                }
                InfoButton(explanation: "Transfers are neither spending nor income.")
            } else {
                LogFormField(title: "Category", symbol: "tag") {
                    Picker("Category", selection: $categoryID) {
                        Text("No category").tag("")
                        ForEach(categories.filter { !$0.hidden || $0.id == categoryID }) { category in
                            Label(category.name, systemImage: CategoryIcon.symbol(for: category.name)).tag(category.id)
                        }
                    }.labelsHidden().accessibilityIdentifier(identifier("category"))
                }
                .disabled(!allows("categoryId"))
            }
            HouseholdDatePicker(title: "Date", date: Binding(
                get: { LedgerDate(rawValue: date) }, set: { date = $0?.rawValue ?? "" }
            ), timezone: app.household?.timezone ?? "UTC")
            .accessibilityIdentifier(identifier("date"))
            .disabled(!allows("date"))
            if mode != .capture && allows("notes") {
                DisclosureGroup("Notes", isExpanded: $showingNotes) {
                    TextField("Notes", text: $notes, axis: .vertical)
                        .focused($focusedField, equals: .notes)
                }
            }
        }
        .onAppear { showingNotes = !notes.isEmpty }
        .onChange(of: notes) { _, value in if !value.isEmpty { showingNotes = true } }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                if focusedField != nil {
                    Spacer()
                    Button("Done") { focusedField = nil }
                        .accessibilityIdentifier("transactionForm.dismissKeyboard")
                }
            }
        }
    }
}
