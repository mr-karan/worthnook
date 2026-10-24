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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var effectViewportHeight = 44
    /// Matches the system Paste button, which grows with the text size.
    @ScaledMetric(relativeTo: .body) private var captureIconSide = 25
    @State private var mode: Mode = .sentence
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
    /// The last recording, kept in memory until the server reads it so Retry can resend it.
    @State private var unsentNote: Data?
    /// What the person said or typed into the draft; the field stays above the draft while it holds one.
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
    enum VoicePhase: Equatable { case idle, recording, sending }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                        if showsSentence {
                            VStack(spacing: Theme.Spacing.grid) {
                                composeField
                                sentenceStatus.frame(maxWidth: .infinity, minHeight: 20, alignment: .leading)
                            }
                        }
                        if reading { DraftPlaceholder().transition(.opacity) }
                        if mode == .form {
                            CardSurface {
                                TransactionForm(mode: .create, amount: $amount, flow: $flow, payee: $payee,
                                                accountID: $accountID, destinationID: $destinationID,
                                                categoryID: $categoryID, date: $dateText, notes: $notes,
                                                accounts: accounts, categories: categories, payees: payees,
                                                confidence: parsedConfidence)
                            }
                            .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
                        }
                        if let error { Text(error).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.destructive).accessibilityIdentifier("log.error") }
                        switchModeLink
                    }
                    .padding(Theme.Spacing.gutter)
                }
                .scrollDismissesKeyboard(.interactively)
                .clipped()
                if mode == .form && existingID == nil {
                    saveBar
                } else if mode == .sentence && !aiUnavailable {
                    captureActions
                }
            }
            .background { DesignBackdrop() }
            .navigationTitle("Log")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.accessibilityIdentifier("log.cancel")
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
                guard !Task.isCancelled else { return }
                if startListening {
                    if voiceAvailable && !aiUnavailable { await beginVoice() }
                    else { voiceError = "Voice notes are off on this server. Type the sentence instead."; sentenceFocused = mode == .sentence }
                } else if mode == .sentence {
                    sentenceFocused = true
                }
            }
            .onAppear { onScreen = true }
            .onDisappear {
                onScreen = false
                cancelVoice()
            }
        }
        // One height: a sheet that grows when the keyboard or a draft arrives moves everything under the finger.
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .tint(Tokens.primary)
    }

    /// The manual form hides the sentence; a read draft keeps it above, so the person can fix the words and send again.
    private var showsSentence: Bool { !aiUnavailable && !(mode == .form && heard == nil) }
    private var sentenceIsEmpty: Bool { sentence.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// The default way in, like a message: one line typed or spoken, sent to be read into a draft.
    private var composeField: some View {
        HStack(alignment: .bottom, spacing: Theme.Spacing.grid) {
            TextField("450 swiggy dinner yesterday from hdfc", text: $sentence, axis: .vertical)
                .lineLimit(1...5)
                .font(.body)
                .focused($sentenceFocused)
                .submitLabel(.send)
                .onSubmit(send)
                .disabled(voice != .idle)
                .padding(.vertical, 10)
                .accessibilityLabel("Transaction sentence")
            // Like Messages: the mic while the field is empty, the send arrow once there is text.
            if voiceAvailable && sentenceIsEmpty || voice != .idle {
                InlineMicButton(listening: voice == .recording, level: recorder.level, action: toggleVoice)
                    .disabled(voice == .sending || (busy && voice == .idle))
            } else {
                Button(action: send) {
                    Image(systemName: reading ? "ellipsis.circle.fill" : "arrow.up.circle.fill")
                        .font(.title)
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(Tokens.primaryForeground, sentenceIsEmpty || busy ? Tokens.mutedForeground.opacity(0.4) : Tokens.primary)
                        .symbolEffect(.pulse, isActive: reading && !reduceMotion)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(sentenceIsEmpty || busy)
                .accessibilityLabel("Read it")
                .accessibilityIdentifier("log.readSentence")
            }
        }
        .padding(.leading, Theme.Spacing.cardInner)
        .padding(.trailing, 2)
        .background(Tokens.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous)
            .strokeBorder(voice == .recording || sentenceFocused ? Tokens.primary : Tokens.border))
        .animation(reduceMotion ? nil : .easeOut(duration: 0.15), value: sentenceIsEmpty)
    }

    private func send() {
        guard !sentenceIsEmpty, !busy, voice == .idle else { return }
        // The keyboard would cover the rows the draft is about to fill.
        sentenceFocused = false
        Task { await parse(SharedContent(text: sentence)) }
    }

    /// One quiet link between the sentence and the form, never a mode switch at the top.
    @ViewBuilder private var switchModeLink: some View {
        if !aiUnavailable && heard == nil && !reading {
            Button(mode == .sentence ? "Fill in a form instead" : "Type it in one line instead") {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                    mode = mode == .sentence ? .form : .sentence
                }
                sentenceFocused = mode == .sentence
            }
            .font(Theme.Typography.rowSubtitle)
            .frame(maxWidth: .infinity)
            .accessibilityIdentifier(mode == .sentence ? "log.useForm" : "log.useSentence")
        }
    }

    @ViewBuilder private var sentenceStatus: some View {
        switch voice {
        case .recording:
            HStack(spacing: Theme.Spacing.grid * 2) {
                Text(Duration.seconds(recorder.elapsed).formatted(.time(pattern: .minuteSecond)))
                    .font(Theme.Typography.rowSubtitle.monospacedDigit()).foregroundStyle(Tokens.foreground)
                Text("Listening. Tap the mic to send.").font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                Spacer(minLength: 0)
                Button("Cancel", role: .cancel, action: cancelVoice)
                    .font(Theme.Typography.rowSubtitle)
                    .accessibilityLabel("Cancel recording")
                    .accessibilityIdentifier("log.voiceCancel")
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("log.listening")
        case .sending:
            WorkingLine(text: "Writing down what you said").accessibilityIdentifier("log.transcribing")
        case .idle:
            if reading {
                WorkingLine(text: "Reading your sentence").accessibilityIdentifier("log.reading")
            } else if let voiceError {
                HStack(spacing: Theme.Spacing.grid * 2) {
                    Text(voiceError).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.destructive)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("log.voiceError")
                    if unsentNote != nil {
                        Button("Retry") { Task { await sendVoice() } }
                            .font(Theme.Typography.rowSubtitle)
                            .accessibilityLabel("Send the voice note again")
                            .accessibilityIdentifier("log.voiceRetry")
                    }
                }
            } else {
                Text(" ").font(Theme.Typography.rowSubtitle).accessibilityHidden(true)
            }
        }
    }

    private func toggleVoice() {
        switch voice {
        case .idle: Task { await beginVoice() }
        case .recording: Task { await finishVoice() }
        case .sending: break
        }
    }

    private func beginVoice() async {
        voiceError = nil
        unsentNote = nil
        sentenceFocused = false
        do { try await recorder.start() } catch {
            switch error {
            case .denied: voiceError = "Worthnook cannot use the microphone. Allow it in Settings > Apps > Worthnook."
            case .unavailable: voiceError = "The microphone is not available."
            case .cancelled: break
            }
            return
        }
        guard onScreen else { recorder.cancel(); return }
        recorder.onLimit = { Task { await finishVoice() } }
        voice = .recording
    }

    private func cancelVoice() {
        recorder.cancel()
        voice = .idle
    }

    private func finishVoice() async {
        guard voice == .recording else { return }
        let note = recorder.stop()
        voice = .idle
        guard let note else { voiceError = "Could not read the recording."; return }
        guard note.seconds >= 0.6 else { voiceError = "That was too short. Tap the mic and speak."; return }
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
            voiceError = "Voice notes are off on this server. Type the sentence instead."
            return
        } catch {
            voice = .idle; busy = false
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            voiceError = "The voice note was not read. \(AppModel.message(for: error))"
            return
        }
        voice = .idle; busy = false; unsentNote = nil
        guard !transcript.isEmpty else { voiceError = "No speech was heard. Tap the mic and speak."; return }
        sentence = transcript
        await parse(SharedContent(text: transcript))
    }

    /// Camera, Photos and Paste in one row pinned above the keyboard, all icons in one style. The clipboard is read only on Paste.
    private var captureActions: some View {
        HStack(spacing: Theme.Spacing.group) {
            Button { showingScanner = true } label: { Label { Text("Camera") } icon: { captureIcon("camera") } }
                .disabled(busy || !VNDocumentCameraViewController.isSupported)
                .accessibilityLabel("Scan receipt with camera")
                .accessibilityIdentifier("log.camera")
            PhotosPicker(selection: $selectedPhoto, matching: .images) { Label { Text("Photos") } icon: { captureIcon("photo") } }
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
            .disabled(busy)
            .accessibilityIdentifier("log.paste")
        }
        .labelStyle(.iconOnly)
        // The system Paste button is always filled and a fixed size; the other two match it.
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.circle)
        .controlSize(.regular)
        .tint(Tokens.primary)
        .frame(maxWidth: .infinity)
        .padding(.vertical, Theme.Spacing.grid)
        .background(.bar)
    }

    private func captureIcon(_ symbol: String) -> some View {
        Image(systemName: symbol).frame(width: captureIconSide, height: captureIconSide)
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
        // Log always opens on the sentence; the form is one tap away.
        mode = .sentence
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
            heard = content.text.isEmpty ? nil : content.text
            // The draft replaces the placeholder in place; a short fade, never a slide.
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { mode = .form }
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
