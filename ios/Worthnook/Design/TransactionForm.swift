import SwiftUI
import WorthnookKit

enum TransactionFlow: String, CaseIterable, Identifiable {
    case expense = "Money out", income = "Money in", transfer = "Transfer"
    var id: String { rawValue }
}

/// The fields a person edits for one row, as strings until Save parses them; Log and the edit sheet share it.
struct TransactionFields: Equatable {
    var amount = ""
    var flow: TransactionFlow = .expense
    var payee = ""
    var accountID = ""
    var destinationID = ""
    var categoryID = ""
    var date: LedgerDate?
    var notes = ""

    init(today: LedgerDate? = nil, accountID: String = "") {
        date = today
        self.accountID = accountID
    }

    init(_ row: WorthnookKit.Transaction, money: MoneyFormatter) {
        amount = money.editableMajor(row.amountCents)
        flow = row.isTransfer ? .transfer : row.amountCents > 0 ? .income : .expense
        payee = row.payeeName ?? ""
        accountID = row.accountId
        destinationID = row.transferAccountId ?? ""
        // The incoming leg of a transfer reads From the other account To this one.
        if row.isTransfer && row.amountCents > 0 { swap(&accountID, &destinationID) }
        categoryID = row.categoryId ?? ""
        date = row.date
        notes = row.notes ?? ""
    }

    /// Money out is negative, money in positive, a transfer leaves the first account.
    func signedCents(_ money: MoneyFormatter) -> Int? {
        guard let cents = money.minorUnits(fromMajor: amount), cents > 0 else { return nil }
        return flow == .income ? cents : -cents
    }

    func input(_ money: MoneyFormatter) -> TransactionInput? {
        guard let cents = signedCents(money), !accountID.isEmpty, let date else { return nil }
        let trimmedPayee = payee.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedNotes = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        if flow == .transfer {
            guard !destinationID.isEmpty, destinationID != accountID else { return nil }
            return TransactionInput(accountId: accountID, amountCents: cents, date: date, notes: trimmedNotes.isEmpty ? nil : trimmedNotes,
                                    transferAccountId: destinationID)
        }
        return TransactionInput(accountId: accountID, amountCents: cents, date: date, categoryId: categoryID.isEmpty ? nil : categoryID,
                                payeeName: trimmedPayee.isEmpty ? nil : trimmedPayee, notes: trimmedNotes.isEmpty ? nil : trimmedNotes)
    }
}

struct LogFormField<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: String
    let symbol: String
    @ViewBuilder let content: () -> Content

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    label
                    content().frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                HStack(spacing: Theme.Spacing.cardInner) {
                    label
                    Spacer(minLength: Theme.Spacing.grid)
                    content().multilineTextAlignment(.trailing)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(minHeight: 52)
    }

    private var label: some View {
        Label {
            Text(title).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
        } icon: {
            Image(systemName: symbol)
                .font(Theme.Typography.symbol)
                .foregroundStyle(Tokens.mutedForeground)
                .frame(width: 28)
                .accessibilityHidden(true)
        }
    }
}

struct TransactionForm: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var typeSize
    @Binding var fields: TransactionFields
    /// Log offers all three kinds. Editing a stored row keeps its kind: an ordinary row cannot become a transfer,
    /// and a transfer leg keeps its two accounts.
    var editing = false
    var confidence: ConfidenceLevel?
    /// Where the draft's category and payee came from, shown beside the field.
    var categoryHint: String?
    var payeeHint: String?
    @FocusState private var focusedField: Field?
    private enum Field: Hashable { case amount, payee, notes }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                HStack {
                    Text("Amount · \(app.money.currencyCode)")
                        .font(Theme.Typography.rowSubtitle)
                        .foregroundStyle(Tokens.mutedForeground)
                    Spacer()
                    if let confidence { ConfidencePill(level: confidence) }
                }
                TextField("0", text: $fields.amount)
                    .font(.system(.largeTitle, weight: .light))
                    .monospacedDigit()
                    .keyboardType(app.money.minorDigits > 0 ? .decimalPad : .numberPad)
                    .focused($focusedField, equals: .amount)
                    .frame(minHeight: 52)
                    .accessibilityIdentifier("form.amount")
                    .accessibilityLabel("Amount in \(app.money.currencyCode)")
            }
            if !fields.amount.isEmpty && fields.signedCents(app.money) == nil {
                Text("Enter a positive amount in \(app.money.currencyCode).")
                    .font(Theme.Typography.helper)
                    .foregroundStyle(Tokens.destructive)
            }
            if !(editing && fields.flow == .transfer) {
                Group {
                    if typeSize.isAccessibilitySize { flowPicker.pickerStyle(.menu) } else { flowPicker.pickerStyle(.segmented) }
                }
            }
            if fields.flow != .transfer {
                LogFormField(title: "Payee", symbol: "person.crop.circle") {
                    VStack(alignment: .trailing, spacing: 2) {
                        TextField("Who was it?", text: $fields.payee)
                            .focused($focusedField, equals: .payee)
                            .textInputAutocapitalization(.words)
                            .accessibilityIdentifier("form.payee")
                        if let payeeHint { SourceHint(text: payeeHint) }
                    }
                }
            }
            LogFormField(title: fields.flow == .transfer ? "From" : "Account", symbol: "building.columns") {
                accountPicker("Account", selection: $fields.accountID)
            }
            .disabled(editing && fields.flow == .transfer)
            if fields.flow == .transfer {
                LogFormField(title: "To", symbol: "arrow.left.arrow.right") {
                    accountPicker("To account", selection: $fields.destinationID)
                }
                .disabled(editing)
                Text("A transfer is neither spending nor income. Paying a card is a transfer to it.")
                    .font(Theme.Typography.helper)
                    .foregroundStyle(Tokens.mutedForeground)
            } else {
                LogFormField(title: "Category", symbol: "tag") {
                    VStack(alignment: .trailing, spacing: 2) {
                        Picker("Category", selection: $fields.categoryID) {
                            Text("No category").tag("")
                            ForEach(app.groups) { group in
                                let members = app.categories.filter { $0.groupId == group.id }
                                if !members.isEmpty {
                                    Section(group.name) {
                                        ForEach(members) { category in
                                            Label(category.name, systemImage: CategoryIcon.symbol(for: category.name)).tag(category.id)
                                        }
                                    }
                                }
                            }
                        }
                        .labelsHidden()
                        .accessibilityIdentifier("form.category")
                        if let categoryHint { SourceHint(text: categoryHint) }
                    }
                }
            }
            LogFormField(title: "Date", symbol: "calendar") {
                HouseholdDatePicker(title: "Date", date: $fields.date, timezone: app.timezone)
                    .labelsHidden()
                    .accessibilityIdentifier("form.date")
            }
            LogFormField(title: "Notes", symbol: "text.alignleft") {
                TextField("Optional", text: $fields.notes, axis: .vertical)
                    .focused($focusedField, equals: .notes)
                    .accessibilityLabel("Notes")
            }
        }
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                if focusedField != nil {
                    Spacer()
                    Button("Done") { focusedField = nil }
                }
            }
        }
    }

    private var flowPicker: some View {
        Picker("Type", selection: $fields.flow) {
            ForEach(TransactionFlow.allCases.filter { !editing || $0 != .transfer }) { Text($0.rawValue).tag($0) }
        }
        .accessibilityLabel("Transaction type")
        .sensoryFeedback(.selection, trigger: fields.flow)
    }

    private func accountPicker(_ title: String, selection: Binding<String>) -> some View {
        Picker(title, selection: selection) {
            Text("Choose account").tag("")
            ForEach(app.accounts) { account in
                Label(account.name, systemImage: account.kind.symbol).tag(account.id)
            }
        }
        .labelsHidden()
    }
}

/// "Payee memory", "Dictionary" or "Model": where a draft's field came from, so a person knows how much to trust it.
struct SourceHint: View {
    let text: String
    var body: some View {
        Label(text, systemImage: "sparkle")
            .font(Theme.Typography.helper)
            .foregroundStyle(Tokens.primary)
            .labelStyle(.titleAndIcon)
            .accessibilityLabel("Filled from \(text)")
    }
}
