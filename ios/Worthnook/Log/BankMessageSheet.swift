import SwiftUI
import WorthnookKit

struct BankMessageSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    var firstCaptureID: String?
    @State private var queue: [Capture] = []
    @State private var position = 0
    @State private var loaded = false
    @State private var accounts: [Account] = []
    @State private var categories: [WorthnookKit.Category] = []
    @State private var payees: [Payee] = []
    @State private var amount = ""
    @State private var flow: TransactionFlow = .expense
    @State private var payee = ""
    @State private var accountID = ""
    @State private var categoryID = ""
    @State private var dateText = ""
    @State private var busy = false
    @State private var error: String?
    @State private var done = 0

    private var capture: Capture? { queue.indices.contains(position) ? queue[position] : nil }
    @FocusState private var focusedField: Field?
    private enum Field: Hashable { case amount, payee }
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 32) {
                    if let capture {
                        message(capture)
                        form
                    } else if loaded {
                        EmptyStateView(symbol: "checkmark", title: "Every bank message is in Activity.")
                    } else {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                    if let error {
                        Text(error)
                            .font(Theme.Typography.bodyCopy)
                            .foregroundStyle(Tokens.destructive)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("bankMessage.error")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Theme.Spacing.gutter)
                .padding(.top, Theme.Spacing.cardInner)
                .padding(.bottom, Theme.Spacing.group)
            }
            .safeAreaInset(edge: .bottom) { if capture != nil { actions } }
            .background { DesignBackdrop() }
            .navigationTitle("Log")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Close") { dismiss() }.accessibilityLabel("Close Log")
                }
                ToolbarItemGroup(placement: .keyboard) {
                    if focusedField != nil {
                        Spacer()
                        Button("Done") { focusedField = nil }
                            .accessibilityIdentifier("transactionForm.dismissKeyboard")
                    }
                }
            }
            .task { await load() }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .sensoryFeedback(.success, trigger: done)
        .tint(Tokens.primary)
    }

    // MARK: Message

    private func message(_ capture: Capture) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            Text(queue.count == 1 ? "1 message" : "\(position + 1) of \(queue.count) messages")
                .font(.title3.weight(.semibold))
                .foregroundStyle(Tokens.foreground)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("bankMessage.progress")
            VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) {
                Eyebrow("What the bank sent").accessibilityAddTraits(.isHeader)
                Text("From \(capture.sender)")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                HStack(alignment: .top, spacing: Theme.Spacing.cardInner) {
                    Rectangle().fill(Tokens.border).frame(width: 2).accessibilityHidden(true)
                    Text(capture.body)
                        .font(Theme.Typography.bodyCopy)
                        .foregroundStyle(Tokens.mutedForeground)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("bankMessage.body")
                }
                .fixedSize(horizontal: false, vertical: true)
                Text(Self.reason(capture))
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("bankMessage.reason")
            }
        }
        .accessibilityElement(children: .contain)
    }

    // MARK: Form

    private var form: some View {
        VStack(alignment: .leading, spacing: 0) {
            Eyebrow("Add it as").accessibilityAddTraits(.isHeader)
                .padding(.bottom, Theme.Spacing.grid * 2)
            Rule()
            amountRow
            payeeRow
            accountRow
            categoryRow
            dateRow
        }
        .disabled(busy)
    }

    // The placeholder and the effect line already say an amount is missing, so this row carries no pill.
    private var amountRow: some View {
        VStack(spacing: 0) {
            BankField("Amount", missing: false) {
                TextField("0", text: $amount)
                    .font(Theme.Typography.rowAmount)
                    .monospacedDigit()
                    .keyboardType(.decimalPad)
                    .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
                    .focused($focusedField, equals: .amount)
                    .accessibilityIdentifier("bankMessage.amount")
                    .accessibilityLabel("Amount in \(app.household?.currencyCode ?? "household currency")")
            }
            BankField("Type", missing: false) { flowPicker }
        }
    }

    @ViewBuilder private var flowPicker: some View {
        let picker = Picker("Direction", selection: $flow) {
            Text(TransactionFlow.expense.rawValue).tag(TransactionFlow.expense)
            Text(TransactionFlow.income.rawValue).tag(TransactionFlow.income)
        }
        .accessibilityLabel("Transaction type")
        .sensoryFeedback(.selection, trigger: flow)
        if typeSize.isAccessibilitySize {
            picker.pickerStyle(.menu)
        } else {
            picker.pickerStyle(.segmented).fixedSize()
        }
    }

    private var payeeRow: some View {
        BankField("Payee", missing: false) {
            VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: Theme.Spacing.grid * 2) {
                TextField("Who was it?", text: $payee)
                    .font(Theme.Typography.bodyCopy)
                    .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
                    .focused($focusedField, equals: .payee)
                    .accessibilityIdentifier("bankMessage.payee")
                let matches = payees.filter { payee.isEmpty || $0.name.localizedCaseInsensitiveContains(payee) }.prefix(5)
                if focusedField == .payee, !matches.isEmpty, !matches.contains(where: { $0.name == payee }) {
                    ScrollView(.horizontal) {
                        HStack {
                            ForEach(matches) { suggestion in
                                Chip(title: suggestion.name, selected: false) { payee = suggestion.name }
                            }
                        }
                    }
                    .scrollIndicators(.hidden)
                    .accessibilityLabel("Known payees")
                }
            }
        }
    }

    private var accountRow: some View {
        let name = accounts.first(where: { $0.id == accountID })?.name
        return Menu {
            Picker("Account", selection: $accountID) {
                ForEach(accounts) { Text($0.name).tag($0.id) }
            }
        } label: {
            BankField("Account", missing: name == nil, chevron: true) {
                if let name { valueText(name) }
            }
        }
        .accessibilityLabel("Account: \(name ?? "Choose")")
        .accessibilityIdentifier("bankMessage.account")
    }

    private var categoryRow: some View {
        let name = categories.first(where: { $0.id == categoryID })?.name
        return Menu {
            Picker("Category", selection: $categoryID) {
                Text("No category").tag("")
                ForEach(categories.filter { !$0.hidden || $0.id == categoryID }) { category in
                    Label(category.name, systemImage: CategoryIcon.symbol(for: category.name)).tag(category.id)
                }
            }
        } label: {
            BankField("Category", missing: false, chevron: true) {
                Text(name ?? "No category")
                    .font(Theme.Typography.bodyCopy)
                    .foregroundStyle(name == nil ? Tokens.mutedForeground : Tokens.foreground)
                    .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
            }
        }
        .accessibilityLabel("Category: \(name ?? "No category")")
        .accessibilityIdentifier("bankMessage.category")
    }

    private var dateRow: some View {
        BankField("Date", missing: LedgerDate(rawValue: dateText) == nil) {
            HouseholdDatePicker(title: "Date", date: Binding(
                get: { LedgerDate(rawValue: dateText) }, set: { dateText = $0?.rawValue ?? "" }
            ), timezone: timezone)
            .labelsHidden()
            .accessibilityIdentifier("bankMessage.date")
        }
    }

    private func valueText(_ text: String) -> some View {
        Text(text)
            .font(Theme.Typography.bodyCopy)
            .foregroundStyle(Tokens.foreground)
            .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
    }

    // MARK: Actions

    private var actions: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            EffectLine(text: effectText)
                .font(Theme.Typography.rowSubtitle)
                .fixedSize(horizontal: false, vertical: true)
            Button { Task { await save() } } label: {
                HStack(spacing: Theme.Spacing.cardInner) {
                    if busy { ProgressView() }
                    Text(busy ? "Adding…" : "Add transaction")
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(!canSave)
            .accessibilityIdentifier("bankMessage.save")
            Button { Task { await notSpending() } } label: { Text("Not spending, remove it").frame(maxWidth: .infinity) }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(busy)
                .accessibilityIdentifier("bankMessage.notSpending")
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.vertical, Theme.Spacing.cardInner)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tokens.background)
        .overlay(alignment: .top) { Rule() }
    }

    private var timezone: String { app.household?.timezone ?? "UTC" }

    /// Why the server did not book it, in plain words; a model error is not a sentence, so it gets a fixed one.
    static func reason(_ capture: Capture) -> String {
        if capture.status == .pending { return "The server has not read this message yet, so nothing was added." }
        if let text = capture.parseError, let first = text.first, first.isUppercase, !text.contains("{") {
            return text.hasSuffix(".") ? text : text + "."
        }
        return "The server could not tell the account or the amount, so nothing was added."
    }

    private var signedAmount: Int? {
        guard let value = app.money.minorUnits(fromMajor: amount), value > 0 else { return nil }
        return flow == .income ? value : -value
    }

    private var canSave: Bool {
        !busy && signedAmount != nil && !accountID.isEmpty && LedgerDate(rawValue: dateText) != nil
    }

    private var effectText: String {
        guard let signedAmount, let account = accounts.first(where: { $0.id == accountID }),
              let date = LedgerDate(rawValue: dateText) else {
            return "Enter the amount and choose the account to add it."
        }
        let category = categories.first(where: { $0.id == categoryID })?.name
        let day = HumanDate.label(date, today: nil, timezone: timezone)
        return "Adds \(app.money.formatSigned(signedAmount)) to \(account.name) on \(day)\(category.map { " as \($0)" } ?? "")."
    }

    private func load() async {
        let client = app.client
        do {
            async let page = client.captures()
            async let a = client.accounts()
            async let c = client.categories()
            async let p = client.payees()
            var captures = try await page.captures
            if let firstCaptureID, let index = captures.firstIndex(where: { $0.id == firstCaptureID }) {
                captures.insert(captures.remove(at: index), at: 0)
            }
            accounts = try await a.filter { !$0.archived }
            categories = try await c
            payees = try await p
            queue = captures
            position = 0
            loaded = true
            prefill()
            if queue.isEmpty { dismiss() }
        } catch {
            loaded = true
            self.error = AppModel.message(for: error)
        }
    }

    private func prefill() {
        error = nil
        guard let capture else { return }
        let draft = capture.draft
        amount = draft?.amountCents.map(app.money.editableMajor) ?? ""
        flow = draft?.isIncome == true ? .income : .expense
        payee = draft?.payeeName ?? draft?.payee ?? ""
        // An unmatched account stays empty, so the person chooses it.
        accountID = accounts.first(where: { $0.id == draft?.accountId })?.id ?? ""
        categoryID = categories.first(where: { $0.id == draft?.categoryId })?.id ?? ""
        dateText = draft?.date?.rawValue
            ?? HouseholdCalendar(timezone: timezone).ledgerDate(Date(timeIntervalSince1970: Double(capture.receivedAt) / 1000)).rawValue
    }

    private func save() async {
        guard let capture, let signedAmount, let date = LedgerDate(rawValue: dateText), !accountID.isEmpty else { return }
        busy = true; error = nil
        defer { busy = false }
        var input = CaptureConfirmInput(accountId: accountID, amountCents: signedAmount, date: date)
        let name = payee.trimmingCharacters(in: .whitespaces)
        if !name.isEmpty { input.payeeName = name }
        if !categoryID.isEmpty { input.categoryId = categoryID }
        do {
            _ = try await app.client.confirmCapture(capture.id, input: input)
            advance()
        } catch APIError.conflict {
            // Another phone or a stored row already holds this message.
            advance()
        } catch {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            self.error = AppModel.message(for: error)
        }
    }

    private func notSpending() async {
        guard let capture else { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            _ = try await app.client.dismissCapture(capture.id)
            advance()
        } catch APIError.notFound, APIError.conflict {
            // Someone already removed or booked it.
            advance()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }

    private func advance() {
        done += 1
        queue.remove(at: position)
        if position >= queue.count { position = 0 }
        if queue.isEmpty { dismiss() } else { prefill() }
    }
}

/// One field of the draft: its name leading, its value trailing, and a warning pill while a required value is missing.
private struct BankField<Value: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    let missing: Bool
    var ask = "Choose"
    var chevron = false
    @ViewBuilder let value: Value

    init(_ title: String, missing: Bool, ask: String = "Choose", chevron: Bool = false, @ViewBuilder value: () -> Value) {
        self.title = title
        self.missing = missing
        self.ask = ask
        self.chevron = chevron
        self.value = value()
    }

    var body: some View {
        VStack(spacing: 0) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
                : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner))
            layout {
                Text(title).font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.mutedForeground)
                if !typeSize.isAccessibilitySize { Spacer(minLength: Theme.Spacing.grid) }
                HStack(spacing: Theme.Spacing.grid * 2) {
                    if missing { StatusPill(text: ask, tone: .behind) }
                    value.fixedSize(horizontal: false, vertical: true)
                    if chevron {
                        Image(systemName: "chevron.up.chevron.down")
                            .font(Theme.Typography.helper)
                            .foregroundStyle(Tokens.mutedForeground)
                            .accessibilityHidden(true)
                    }
                }
            }
            .padding(.vertical, Theme.Spacing.cardInner)
            .frame(minHeight: Theme.Spacing.rowMinHeight)
            Rule()
        }
        .contentShape(Rectangle())
    }
}
