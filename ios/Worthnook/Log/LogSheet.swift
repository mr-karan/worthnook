import SwiftUI
import WorthnookKit

/// Quick Log: type a sentence, the server reads it into a draft, a person checks it and saves.
/// With AI off on the server the form is the whole sheet; nothing is written until Save.
struct LogSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let initialText: String
    @State private var sentence = ""
    @State private var fields = TransactionFields()
    @State private var draft: QuickEntryDraft?
    @State private var showsForm = false
    @State private var reading = false
    @State private var saving = false
    @State private var error: String?
    @State private var savedFeedback = 0
    @FocusState private var sentenceFocused: Bool

    init(initialText: String = "") { self.initialText = initialText }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                    if app.aiEnabled {
                        compose
                    } else {
                        Label("AI is off on this server, so fill in the form. The owner can turn it on with a model key.",
                              systemImage: "sparkles.slash")
                            .font(Theme.Typography.helper)
                            .foregroundStyle(Tokens.mutedForeground)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if reading { DraftPlaceholder().transition(.opacity) }
                    if showsForm || !app.aiEnabled {
                        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                            if draft?.amountGrounding == "ungrounded" {
                                Label("The amount is not written in your sentence. Check it.", systemImage: "exclamationmark.triangle")
                                    .font(Theme.Typography.helper)
                                    .foregroundStyle(Tokens.warning)
                            }
                            CardSurface {
                                TransactionForm(fields: $fields, confidence: draft?.confidenceLevel,
                                                categoryHint: categoryHint, payeeHint: payeeHint)
                            }
                        }
                        .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
                    }
                    if let error {
                        Text(error).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.destructive)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("log.error")
                    }
                    if app.aiEnabled && !showsForm && !reading {
                        Button("Fill in the form instead") { withAnimation { showsForm = true } }
                            .font(Theme.Typography.rowSubtitle)
                            .accessibilityIdentifier("log.manual")
                    }
                }
                .padding(Theme.Spacing.gutter)
                .animation(reduceMotion ? nil : .snappy, value: showsForm)
                .animation(reduceMotion ? nil : .snappy, value: reading)
            }
            .scrollDismissesKeyboard(.interactively)
            .background { DesignBackdrop() }
            .navigationTitle("Log")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(!canSave)
                        .accessibilityIdentifier("log.save")
                }
            }
            .sensoryFeedback(.success, trigger: savedFeedback)
        }
        .presentationDragIndicator(.visible)
        .onAppear {
            fields = TransactionFields(today: app.today, accountID: app.accounts.first?.id ?? "")
            sentence = initialText
            if app.aiEnabled && !initialText.isEmpty { Task { await read() } }
            else if app.aiEnabled { sentenceFocused = true }
        }
    }

    private var compose: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            HStack(alignment: .bottom, spacing: Theme.Spacing.cardInner) {
                TextField("450 swiggy dinner on HDFC card", text: $sentence, axis: .vertical)
                    .font(Theme.Typography.bodyCopy)
                    .lineLimit(1...4)
                    .focused($sentenceFocused)
                    .submitLabel(.go)
                    .onSubmit { Task { await read() } }
                    .accessibilityIdentifier("log.sentence")
                Button { Task { await read() } } label: {
                    Image(systemName: "arrow.up")
                        .font(Theme.Typography.symbol.weight(.semibold))
                        .foregroundStyle(Tokens.primaryForeground)
                        .frame(width: 36, height: 36)
                        .background(canRead ? Tokens.primary : Tokens.muted, in: Circle())
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.plain)
                .disabled(!canRead)
                .accessibilityLabel("Read the sentence")
                .accessibilityIdentifier("log.read")
            }
            .padding(.leading, Theme.Spacing.gutter)
            .padding(.trailing, Theme.Spacing.grid)
            .padding(.vertical, Theme.Spacing.grid)
            .chromeSurface(RoundedRectangle(cornerRadius: 26, style: .continuous))
            if reading { WorkingLine(text: "Reading your sentence…") }
            else if draft == nil {
                Text("Amount, payee, account and category in your own words. You check the draft before it is saved.")
                    .font(Theme.Typography.helper)
                    .foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var canRead: Bool { !reading && !sentence.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var canSave: Bool { !saving && !reading && fields.input(app.money) != nil && (showsForm || !app.aiEnabled) }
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
        reading = true
        error = nil
        sentenceFocused = false
        defer { reading = false }
        do {
            let parsed = try await app.client.parse(sentence.trimmingCharacters(in: .whitespacesAndNewlines), today: app.today)
            draft = parsed
            apply(parsed)
            withAnimation { showsForm = true }
        } catch {
            self.error = AppModel.message(for: error) + " Fill in the form instead."
            withAnimation { showsForm = true }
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
        guard let input = fields.input(app.money) else { return }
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
