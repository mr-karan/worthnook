import SwiftUI
import PhotosUI
import UIKit
import UniformTypeIdentifiers
import VisionKit
import WorthnookKit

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

struct LogSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var effectViewportHeight = 44
    @State private var mode: Mode = .form
    @State private var sentence = ""
    @State private var amount = ""
    @State private var payee = ""
    @State private var accountID = ""
    @State private var destinationID = ""
    @State private var categoryID = ""
    @State private var dateText = ""
    @State private var notes = ""
    @State private var flow: TransactionFlow = .expense
    @State private var accounts: [Account] = []
    @State private var categories: [WorthnookKit.Category] = []
    @State private var payees: [Payee] = []
    @State private var selectedPhoto: PhotosPickerItem?
    @State private var showingScanner = false
    @State private var busy = false
    @State private var reading = false
    @State private var error: String?
    @State private var existingID: String?
    @State private var saved = false
    @State private var aiUnavailable = false
    @State private var parsedConfidence: ConfidenceLevel?
    @State private var recorder = VoiceRecorder()
    @State private var voice: VoicePhase = .idle
    @State private var voiceAvailable = false
    @State private var holdingMic = false
    /// The last recording, kept in memory until the server reads it so Retry can resend it.
    @State private var unsentNote: Data?
    @State private var heard: String?
    @State private var voiceError: String?
    /// False once the sheet is gone, so a start still waiting on loading or the permission prompt never records.
    @State private var onScreen = false
    @FocusState private var sentenceFocused: Bool
    var initialAmount: String? = nil
    var initialPayee: String? = nil
    var initialAccount: String? = nil
    var startListening = false

    enum Mode: String, CaseIterable, Identifiable { case sentence = "Sentence", form = "Form"; var id: String { rawValue } }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                        if voiceAvailable && !aiUnavailable {
                            voiceSection
                        }
                        if !aiUnavailable {
                            captureActions
                            if typeSize.isAccessibilitySize {
                                modePicker.pickerStyle(.menu)
                            } else {
                                modePicker.pickerStyle(.segmented)
                            }
                        }

                        if mode == .sentence {
                            VStack(alignment: .leading, spacing: 16) {
                                Text("Describe what happened").font(Theme.Typography.sectionHeader)
                                TextField("450 swiggy dinner yesterday from hdfc", text: $sentence, axis: .vertical)
                                    .lineLimit(4...7)
                                    .focused($sentenceFocused)
                                    .accessibilityLabel("Transaction sentence")
                                    .padding(Theme.Spacing.cardInner)
                                    .background(Tokens.card, in: RoundedRectangle(cornerRadius: Theme.radius))
                                Button("Read it") { Task { await parse(SharedContent(text: sentence)) } }
                                    .frame(maxWidth: .infinity)
                                    .buttonStyle(PrimaryButtonStyle())
                                    .disabled(sentence.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
                                    .accessibilityIdentifier("log.readSentence")
                            }
                        }
                        if let heard, mode == .form {
                            heardCard(heard)
                        }
                        if mode == .form || !amount.isEmpty {
                            CardSurface {
                                TransactionForm(mode: .create, amount: $amount, flow: $flow, payee: $payee,
                                                accountID: $accountID, destinationID: $destinationID,
                                                categoryID: $categoryID, date: $dateText, notes: $notes,
                                                accounts: accounts, categories: categories, payees: payees,
                                                confidence: parsedConfidence)
                            }
                        }
                        if reading {
                            ProgressView("Reading…")
                                .frame(maxWidth: .infinity)
                                .accessibilityIdentifier("log.reading")
                        }
                        if let error { Text(error).foregroundStyle(Tokens.destructive).accessibilityIdentifier("log.error") }
                    }
                    .padding(Theme.Spacing.gutter)
                }
                .clipped()
                if (mode == .form || !amount.isEmpty) && existingID == nil {
                    saveBar
                }
            }
            .background { DesignBackdrop() }
            .navigationTitle("Log")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Close") { dismiss() }.accessibilityLabel("Close Log")
                }
                ToolbarItem(placement: .confirmationAction) {
                    if mode == .form || !amount.isEmpty {
                        Button("Save") { Task { await save() } }
                            .disabled(!canSave)
                            .accessibilityIdentifier("log.saveToolbar")
                    }
                }
                ToolbarItemGroup(placement: .keyboard) {
                    if sentenceFocused {
                        Spacer()
                        Button("Done") { sentenceFocused = false }
                    }
                }
            }
            .navigationDestination(item: $existingID) { TransactionDetailView(transactionID: $0) }
            .fullScreenCover(isPresented: $showingScanner) {
                ReceiptScanner { image in
                    guard let data = image.jpegData(compressionQuality: 0.9) else { error = "Could not read the scan."; return }
                    Task { await parse(SharedContent(text: "", imageData: data)) }
                }
                .ignoresSafeArea()
            }
            .onChange(of: selectedPhoto) { _, photo in
                guard let photo else { return }
                selectedPhoto = nil
                Task {
                    guard let data = try? await photo.loadTransferable(type: Data.self) else { error = "Could not read the selected photo."; return }
                    await parse(SharedContent(text: "", imageData: data))
                }
            }
            .onChange(of: mode) { _, value in
                if value == .sentence && amount.isEmpty { sentenceFocused = true }
            }
            .task {
                await loadContext()
                if startListening && voiceAvailable && !aiUnavailable && !Task.isCancelled { await beginVoice(held: false) }
            }
            .onAppear { onScreen = true }
            .onDisappear {
                onScreen = false
                cancelVoice()
            }
        }
        .presentationDetents(mode == .form || !amount.isEmpty || typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationDragIndicator(.visible)
        .tint(Tokens.primary)
    }

    private var voiceSection: some View {
        VStack(spacing: Theme.Spacing.cardInner) {
            VoiceNoteControl(
                phase: voice, level: recorder.level, elapsed: recorder.elapsed,
                onPress: pressMic, onRelease: releaseMic,
                onToggle: {
                    if case .recording = voice { Task { await finishVoice() } }
                    else { Task { await beginVoice(held: false) } }
                },
                onCancel: cancelVoice
            )
            .disabled(busy && voice != .sending)
            if let voiceError {
                Text(voiceError)
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(Tokens.destructive)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("log.voiceError")
            }
            if unsentNote != nil && voice == .idle {
                Button { Task { await sendVoice() } } label: { Label("Retry", systemImage: "arrow.clockwise") }
                    .buttonStyle(SecondaryButtonStyle())
                    .accessibilityLabel("Send the voice note again")
                    .accessibilityIdentifier("log.voiceRetry")
            }
        }
    }

    private func heardCard(_ text: String) -> some View {
        CardSurface {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner) {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    Text("You said").font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    Text("“\(text)”").font(Theme.Typography.bodyCopy).accessibilityIdentifier("log.heard")
                    Text("Check the fields below, then save.")
                        .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: Theme.Spacing.grid)
                Button("Edit") {
                    sentence = text
                    mode = .sentence
                    sentenceFocused = true
                }
                .accessibilityLabel("Edit what you said")
                .accessibilityIdentifier("log.editHeard")
            }
        }
    }

    private func pressMic() {
        holdingMic = true
        if voice == .idle { Task { await beginVoice(held: true) } }
    }

    private func releaseMic(cancelled: Bool) {
        holdingMic = false
        guard case .recording = voice else { return }
        if cancelled { cancelVoice() } else { Task { await finishVoice() } }
    }

    private func beginVoice(held: Bool) async {
        voiceError = nil
        unsentNote = nil
        do { try await recorder.start() } catch {
            switch error {
            case .denied: voiceError = "Worthnook cannot use the microphone. Allow it in Settings > Apps > Worthnook."
            case .unavailable: voiceError = "The microphone is not available."
            case .cancelled: break
            }
            return
        }
        guard onScreen else { recorder.cancel(); return }
        // The finger lifted before recording began, for example to answer the permission prompt.
        if held && !holdingMic {
            recorder.cancel()
            voiceError = "Hold the mic while you speak."
            return
        }
        recorder.onLimit = { Task { await finishVoice() } }
        voice = .recording(held: held)
    }

    private func cancelVoice() {
        recorder.cancel()
        voice = .idle
    }

    private func finishVoice() async {
        guard case .recording = voice else { return }
        let note = recorder.stop()
        voice = .idle
        guard let note else { voiceError = "Could not read the recording."; return }
        guard note.seconds >= 0.6 else { voiceError = "Hold the mic while you speak."; return }
        unsentNote = note.audio
        await sendVoice()
    }

    private func sendVoice() async {
        guard let audio = unsentNote else { return }
        voice = .sending; busy = true; voiceError = nil
        let transcript: String
        do {
            transcript = try await app.client.transcribe(audio, format: .m4a)
        } catch APIError.aiUnavailable {
            voice = .idle; busy = false; unsentNote = nil; voiceAvailable = false
            error = "Voice notes are off on this server. Type the sentence instead."
            return
        } catch {
            voice = .idle; busy = false
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            voiceError = "The voice note was not read. \(AppModel.message(for: error))"
            return
        }
        voice = .idle; busy = false; unsentNote = nil
        guard !transcript.isEmpty else { voiceError = "No speech was heard. Hold the mic and speak."; return }
        heard = transcript
        await parse(SharedContent(text: transcript))
    }

    /// The clipboard is read only when the person taps Paste.
    private var captureActions: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Text("Make a draft from").font(Theme.Typography.sectionHeader)
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
                : AnyLayout(HStackLayout(spacing: Theme.Spacing.grid))
            layout {
                Button { showingScanner = true } label: { Label("Camera", systemImage: "camera") }
                    .buttonStyle(SecondaryButtonStyle())
                    .disabled(busy || !VNDocumentCameraViewController.isSupported)
                    .accessibilityLabel("Scan receipt with camera")
                    .accessibilityIdentifier("log.camera")
                PhotosPicker(selection: $selectedPhoto, matching: .images) { Label("Photos", systemImage: "photo") }
                    .buttonStyle(SecondaryButtonStyle())
                    .disabled(busy)
                    .accessibilityLabel("Choose receipt photo")
                    .accessibilityIdentifier("log.photos")
                PasteButton(supportedContentTypes: [.image, .plainText, .url]) { providers in
                    Task { @MainActor in
                        let content = await SharedContent.read(providers)
                        guard !content.isEmpty else { error = "The clipboard has no text or image to read."; return }
                        await parse(content)
                    }
                }
                .labelStyle(.titleAndIcon)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .tint(Tokens.primary)
                .disabled(busy)
                .accessibilityIdentifier("log.paste")
            }
        }
    }

    private var modePicker: some View {
        Picker("Entry mode", selection: Binding(
            get: { mode },
            set: { selected in
                mode = selected
                if let id = app.me?.id {
                    UserDefaults(suiteName: "group.dev.mrkaran.worthnook")?.set(selected.rawValue, forKey: "logMode.\(id)")
                }
            }
        )) {
            ForEach(Mode.allCases) { Text($0.rawValue).tag($0) }
        }
        .accessibilityLabel("Entry mode")
        .sensoryFeedback(.selection, trigger: mode)
    }

    private var saveBar: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            if typeSize.isAccessibilitySize {
                ScrollView {
                    EffectLine(text: effectText)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(height: effectViewportHeight)
                .accessibilityLabel("Transaction effect")
            } else {
                EffectLine(text: effectText).fixedSize(horizontal: false, vertical: true)
            }
            Button { Task { await save() } } label: {
                HStack(spacing: Theme.Spacing.cardInner) {
                    if busy { ProgressView() }
                    if saved {
                        Image(systemName: "checkmark.circle.fill")
                        Text("Saved")
                    } else {
                        Text(busy ? "Saving…" : "Save")
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(!canSave)
            .accessibilityIdentifier("log.save")
            .sensoryFeedback(.success, trigger: saved)
        }
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.vertical, Theme.Spacing.cardInner)
        .fixedSize(horizontal: false, vertical: true)
        .background(Tokens.card)
    }

    private var effectText: String {
        guard let signedAmount, let account = accounts.first(where: { $0.id == accountID }),
              let date = LedgerDate(rawValue: dateText) else {
            let missing = [signedAmount == nil ? "amount" : nil,
                           accounts.contains(where: { $0.id == accountID }) ? nil : "account",
                           LedgerDate(rawValue: dateText) == nil ? "date" : nil].compactMap { $0 }
            return "Add the \(ListFormatter.localizedString(byJoining: missing)) to save."
        }
        let day = HumanDate.range(date, date, timezone: app.household?.timezone ?? "UTC")
        return "Records \(app.money.formatSigned(signedAmount)) \(flow == .transfer ? "from" : "in") \(account.name) on \(day)\(categoryID.isEmpty ? "" : " as " + (categories.first(where: { $0.id == categoryID })?.name ?? ""))\(flow == .transfer ? " to " + (accounts.first(where: { $0.id == destinationID })?.name ?? "another account") + "; neither spending nor income" : "")."
    }

    private var signedAmount: Int? {
        guard let value = app.money.minorUnits(fromMajor: amount), value > 0 else { return nil }
        return flow == .income ? value : -value
    }
    private var canSave: Bool {
        !busy && signedAmount != nil && !accountID.isEmpty && LedgerDate(rawValue: dateText) != nil
            && (flow != .transfer || (!destinationID.isEmpty && destinationID != accountID))
    }

    private func loadContext() async {
        guard let person = app.me, let household = app.household else { error = "Household details unavailable. Pull to refresh."; return }
        mode = Mode(rawValue: UserDefaults(suiteName: "group.dev.mrkaran.worthnook")?.string(forKey: "logMode.\(person.id)") ?? "") ?? .form
        aiUnavailable = !household.aiEnabled
        voiceAvailable = household.aiEnabled && household.voiceEnabled == true
        if aiUnavailable { mode = .form }
        if let initialAmount { amount = initialAmount; mode = .form }
        if let initialPayee { payee = initialPayee; mode = .form }
        do {
            let client = app.client
            async let a = client.accounts()
            async let c = client.categories()
            async let p = client.payees()
            async let o = client.overview()
            accounts = try await a.filter { !$0.archived }
            categories = try await c
            payees = try await p
            let today = try await o.period.today
            dateText = today?.rawValue ?? householdDate(timezone: household.timezone)
            accountID = accounts.first(where: {
                guard let initialAccount else { return false }
                return $0.id == initialAccount || $0.name.localizedCaseInsensitiveCompare(initialAccount) == .orderedSame
            })?.id
                ?? accounts.first(where: { $0.id == UserDefaults(suiteName: "group.dev.mrkaran.worthnook")?.string(forKey: "lastLogAccount.\(person.id)") })?.id
                ?? accounts.first?.id ?? ""
            destinationID = accounts.first(where: { $0.id != accountID })?.id ?? ""
        } catch { self.error = "Could not load accounts, categories or payees. \(AppModel.message(for: error))" }
    }

    private func parse(_ content: SharedContent) async {
        guard let household = app.household, let today = LedgerDate(rawValue: dateText) else { error = "Household date is not available."; return }
        busy = true; reading = true; error = nil
        defer { busy = false; reading = false }
        if !content.text.isEmpty { sentence = content.text }
        var request = QuickEntryRequest(text: content.text, today: today, minorDigits: household.minorDigits)
        request.accounts = accounts.map { NamedRow(id: $0.id, name: $0.name) }
        request.categories = categories.filter { !$0.hidden }.map { NamedRow(id: $0.id, name: $0.name) }
        request.payees = payees.map { QuickEntryPayee(name: $0.name) }
        if let imageData = content.imageData {
            guard let jpeg = ReceiptImage.jpeg(from: imageData) else { error = "Could not prepare the image for reading."; return }
            request.imageBase64 = jpeg.base64EncodedString()
            request.imageMimeType = "image/jpeg"
        }
        do {
            let draft = try await app.client.parseQuickEntry(request)
            amount = app.money.editableMajor(draft.amountCents)
            parsedConfidence = draft.confidenceLevel
            flow = draft.isIncome ? .income : .expense
            payee = draft.payeeName ?? ""
            accountID = accounts.first(where: { $0.id == draft.accountId })?.id ?? accountID
            categoryID = categories.first(where: { $0.id == draft.categoryId })?.id ?? ""
            dateText = draft.date?.rawValue ?? today.rawValue
            notes = draft.notes ?? content.text
            mode = .form
            aiUnavailable = false
        } catch APIError.aiUnavailable {
            parsedConfidence = nil
            aiUnavailable = true
            notes = content.text
            mode = .form
            error = content.text.isEmpty ? "Reading is unavailable. Fill in the form." : "Reading is unavailable. Fill in the form; the text is in Notes."
        } catch { self.error = AppModel.message(for: error) }
    }

    private func save() async {
        guard let signedAmount, let date = LedgerDate(rawValue: dateText) else { error = "Complete the amount and date."; return }
        guard flow != .transfer || (destinationID != accountID && !destinationID.isEmpty) else { error = "Choose two different accounts."; return }
        busy = true; error = nil
        defer { busy = false }
        var input = TransactionInput(accountId: accountID, amountCents: signedAmount, date: date)
        if flow == .transfer { input.transferAccountId = destinationID }
        else if !categoryID.isEmpty { input.categoryId = categoryID }
        if !payee.trimmingCharacters(in: .whitespaces).isEmpty { input.payeeName = payee.trimmingCharacters(in: .whitespaces) }
        if !notes.isEmpty { input.notes = notes }
        do {
            let client = app.client
            let user = try client.userID()
            _ = try await client.createTransaction(input)
            UserDefaults(suiteName: "group.dev.mrkaran.worthnook")?.set(accountID, forKey: "lastLogAccount.\(user)")
            saved = true
            try? await Task.sleep(for: .milliseconds(260))
            dismiss()
        } catch APIError.conflict(let id) {
            if let id { existingID = id }
            else { error = "This transaction already exists, but its record could not be opened." }
        } catch {
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            self.error = AppModel.message(for: error)
        }
    }
}

func householdDate(timezone: String) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: timezone) ?? .gmt
    let parts = calendar.dateComponents([.year, .month, .day], from: Date())
    return String(format: "%04d-%02d-%02d", parts.year ?? 1, parts.month ?? 1, parts.day ?? 1)
}

private struct ReceiptScanner: UIViewControllerRepresentable {
    /// Enough for a long receipt; more pages only make the image too small to read.
    static let maxPages = 3
    let onImage: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss
    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let scanner = VNDocumentCameraViewController()
        scanner.delegate = context.coordinator
        return scanner
    }
    func updateUIViewController(_ controller: VNDocumentCameraViewController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(onImage: onImage, dismiss: dismiss) }
    @MainActor final class Coordinator: NSObject, @preconcurrency VNDocumentCameraViewControllerDelegate {
        let onImage: (UIImage) -> Void
        let dismiss: DismissAction
        init(onImage: @escaping (UIImage) -> Void, dismiss: DismissAction) { self.onImage = onImage; self.dismiss = dismiss }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            let pages = (0..<min(scan.pageCount, ReceiptScanner.maxPages)).map(scan.imageOfPage(at:))
            if let image = Self.stacked(pages) { onImage(image) }
            dismiss()
        }
        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) { dismiss() }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) { dismiss() }

        private static func stacked(_ pages: [UIImage]) -> UIImage? {
            guard let first = pages.first else { return nil }
            guard pages.count > 1 else { return first }
            let width = pages.map(\.size.width).max() ?? first.size.width
            let heights = pages.map { $0.size.height * width / $0.size.width }
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            return UIGraphicsImageRenderer(size: CGSize(width: width, height: heights.reduce(0, +)), format: format).image { _ in
                var y: CGFloat = 0
                for (page, height) in zip(pages, heights) {
                    page.draw(in: CGRect(x: 0, y: y, width: width, height: height))
                    y += height
                }
            }
        }
    }
}
