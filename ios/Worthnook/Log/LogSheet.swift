import PhotosUI
import SwiftUI
import WorthnookKit

struct LogSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let initialText: String
    let capture: CaptureMode?
    let receipt: ExpenseSuggestion?
    @State private var sentence = ""
    @State private var fields = TransactionFields()
    @State private var draft: QuickEntryDraft?
    @State private var sheet: CaptureMode?
    @State private var choosePhoto = false
    @State private var photo: PhotosPickerItem?
    @State private var reading = false
    @State private var saving = false
    @State private var error: String?
    @State private var savedFeedback = 0
    @FocusState private var sentenceFocused: Bool

    init(initialText: String = "", capture: CaptureMode? = nil, receipt: ExpenseSuggestion? = nil) {
        self.initialText = initialText
        self.capture = capture
        self.receipt = receipt
    }

    private var canRead: Bool { !reading && !saving && !sentence.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var canSave: Bool { !saving && !reading && fields.input(app.money) != nil }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                    if fields.flow != .transfer {
                        captureButtons
                        if app.aiEnabled || !sentence.isEmpty { compose }
                    }
                    if reading { WorkingLine(text: photo == nil ? "Reading entry…" : "Reading receipt…") }
                    if let error {
                        Text(error).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.destructive)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("log.error")
                    }
                    if draft?.amountGrounding == "ungrounded" {
                        Label("Check the amount. It wasn’t in your sentence.", systemImage: "exclamationmark.triangle")
                            .font(Theme.Typography.helper).foregroundStyle(Tokens.warning)
                    }
                    TransactionForm(fields: $fields, confidence: draft?.confidenceLevel,
                                    categoryHint: categoryHint, payeeHint: payeeHint)
                }
                .padding(Theme.Spacing.gutter)
                .disabled(reading || saving)
            }
            .scrollDismissesKeyboard(.interactively)
            .background { DesignBackdrop() }
            .navigationTitle("Log")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button { Task { await save() } } label: {
                        if saving { ProgressView() } else { Text("Save") }
                    }
                    .disabled(!canSave)
                    .accessibilityIdentifier("log.save")
                }
            }
            .sensoryFeedback(.success, trigger: savedFeedback)
        }
        .interactiveDismissDisabled(saving)
        .presentationDragIndicator(.visible)
        .photosPicker(isPresented: $choosePhoto, selection: $photo, matching: .images)
        .sheet(item: $sheet) { mode in
            if mode == .voice {
                VoiceCapture { phrase in
                    if let suggestion = ExpenseSuggestion(phrase: phrase, money: app.money) {
                        apply(suggestion)
                    } else {
                        sentence = phrase
                        error = "Check the words, then tap the arrow to fill in the form."
                    }
                }
            } else {
                NearbyPayees { fields.payee = $0; error = nil }
            }
        }
        .task(id: photo) { if let photo { await scan(photo) } }
        .task(id: app.today != nil) {
            guard fields.date == nil, app.today != nil else { return }
            fields = TransactionFields(today: app.today, accountID: app.accounts.first?.id ?? "")
            sentence = initialText
            if let receipt { apply(receipt) }
            else if capture == .receipt { choosePhoto = true }
            else if let capture { sheet = capture }
            else if !initialText.isEmpty { await read() }
        }
    }

    private var captureButtons: some View {
        HStack(spacing: Theme.Spacing.grid * 2) {
            Button { choosePhoto = true } label: { captureLabel("Receipt", "photo") }
                .accessibilityIdentifier("capture.receipt")
            Button { sheet = .nearby } label: { captureLabel("Nearby", "location") }
                .accessibilityIdentifier("capture.nearby")
            Button { sheet = .voice } label: { captureLabel("Voice", "waveform") }
                .accessibilityIdentifier("capture.voice")
        }
        .buttonStyle(.plain)
    }

    private func captureLabel(_ title: String, _ symbol: String) -> some View {
        VStack(spacing: 5) {
            Image(systemName: symbol).font(.body.weight(.medium)).accessibilityHidden(true)
            Text(title).font(.caption.weight(.medium))
        }
        .frame(maxWidth: .infinity, minHeight: 44)
        .padding(.vertical, 8)
        .foregroundStyle(Tokens.primary)
        .background(Tokens.moneyInSoft, in: RoundedRectangle(cornerRadius: 16))
    }

    private var compose: some View {
        HStack {
            TextField("450 at Swiggy for dinner", text: $sentence, axis: .vertical)
                .lineLimit(1...4)
                .focused($sentenceFocused)
                .submitLabel(.go)
                .onSubmit { Task { await read() } }
                .accessibilityIdentifier("log.sentence")
            Button("Fill in the form", systemImage: "arrow.up") { Task { await read() } }
                .buttonStyle(.glassProminent)
                .labelStyle(.iconOnly)
                .disabled(!canRead)
                .accessibilityIdentifier("log.read")
        }
        .padding(.leading, Theme.Spacing.gutter)
        .padding(.trailing, Theme.Spacing.grid)
        .padding(.vertical, Theme.Spacing.grid)
        .background(Tokens.muted, in: RoundedRectangle(cornerRadius: 24))
    }

    private func scan(_ item: PhotosPickerItem) async {
        reading = true
        error = nil
        defer { photo = nil; reading = false }
        do {
            guard let data = try await item.loadTransferable(type: Data.self) else { throw CocoaError(.fileReadUnknown) }
            guard let suggestion = try await ExpenseSuggestion.scan(data, money: app.money) else {
                error = "Couldn’t find a single total. Enter the amount below."
                return
            }
            apply(suggestion)
        } catch {
            self.error = "Couldn’t read that photo. Try a clear photo of the receipt."
        }
    }

    private func apply(_ suggestion: ExpenseSuggestion) {
        draft = nil
        error = nil
        sentence = ""
        fields.amount = app.money.editableMajor(suggestion.amountCents)
        if let payee = suggestion.payee { fields.payee = payee }
        fields.flow = .expense
    }

    private var categoryHint: String? {
        guard let draft, let id = draft.categoryId, id == fields.categoryID else { return nil }
        return draft.categorySource?.label
    }
    private var payeeHint: String? {
        guard let draft, let name = draft.payeeName, name == fields.payee, let source = draft.payeeSource else { return nil }
        return source == .payeeMemory ? "Payee memory" : "Model"
    }

    private func read() async {
        guard canRead else { return }
        guard app.aiEnabled else {
            if let suggestion = ExpenseSuggestion(phrase: sentence, money: app.money) {
                apply(suggestion)
            } else {
                error = "Use one amount and a payee, like Coffee 150."
            }
            return
        }
        reading = true
        error = nil
        sentenceFocused = false
        defer { reading = false }
        do {
            let parsed = try await app.client.parse(sentence.trimmingCharacters(in: .whitespacesAndNewlines), today: app.today)
            draft = parsed
            apply(parsed)
            sentence = ""
        } catch {
            self.error = AppModel.message(for: error) + " Fill in the form instead."
        }
    }

    private func apply(_ draft: QuickEntryDraft) {
        var next = fields
        next.amount = draft.amountCents == 0 ? "" : app.money.editableMajor(draft.amountCents)
        next.flow = draft.isIncome ? .income : .expense
        next.payee = draft.payeeName ?? ""
        if let id = draft.accountId, app.accounts.contains(where: { $0.id == id }) { next.accountID = id }
        next.categoryID = draft.categoryId.flatMap { id in app.categories.contains { $0.id == id } ? id : nil } ?? ""
        next.date = draft.date
        next.notes = draft.notes ?? ""
        fields = next
    }

    private func save() async {
        guard canSave, let input = fields.input(app.money) else { return }
        saving = true
        error = nil
        defer { saving = false }
        do {
            _ = try await app.client.createTransaction(input)
            savedFeedback += 1
            await app.changed()
            dismiss()
        } catch {
            self.error = AppModel.message(for: error)
        }
    }
}
