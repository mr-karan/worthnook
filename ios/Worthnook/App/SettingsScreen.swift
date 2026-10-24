import SwiftUI
import LocalAuthentication
import UIKit
import UserNotifications
import WorthnookKit

struct SettingsScreen: View {
    @Environment(AppModel.self) private var app
    @AppStorage(Appearance.storageKey) private var appearance: Appearance = .system
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var notificationStatus: UNAuthorizationStatus = .notDetermined
    @State private var notificationError: String?
    @State private var lockError: String?
    @State private var captureSenders: [String: Int] = [:]
    @State private var captureHistoryError: String?
    @State private var signOutError: String?
    @State private var reminderError: String?
    @State private var path: [Page]
    /// How many trigger words the copier has handed out, so each tap copies the next one.
    @State private var copiedWords = 0
    @State private var promptCopied = false

    enum Page: Hashable { case capture }

    /// Home opens Settings straight on the capture guide when capture looks off.
    init(startsOnCapture: Bool = false) {
        _path = State(initialValue: startsOnCapture ? [.capture] : [])
    }

    var body: some View {
        @Bindable var app = app
        NavigationStack(path: $path) {
            Form {
                Section("You") {
                    SettingRow(signedInAs, subtitle: app.session.map { "Server \($0.server.serialized)" } ?? "No server")
                    if let url = app.serverURL {
                        Link(destination: url.appendingPathComponent("app/settings")) {
                            SettingRow("Household settings", subtitle: "Accounts, rules and month start day are on the web.") {
                                Image(systemName: "arrow.up.right").foregroundStyle(Tokens.mutedForeground).accessibilityHidden(true)
                            }
                        }
                    }
                    Button(role: .destructive) { Task { await signOut() } } label: {
                        Text(app.signingOut ? "Logging out…" : "Log out")
                            .font(Theme.Typography.rowTitle)
                            .foregroundStyle(Tokens.destructive)
                    }
                    .disabled(app.signingOut)
                    if let signOutError { ErrorLine(text: signOutError) }
                }
                .listRowBackground(Tokens.card)
                Section("Bank messages") {
                    NavigationLink(value: Page.capture) {
                        SettingRow("Capture setup", subtitle: captureState)
                    }
                    .accessibilityIdentifier("settings.captureSetup")
                }
                .listRowBackground(Tokens.card)
                Section("Reminders") {
                    Toggle(isOn: Binding(get: { app.cardBillRemindersEnabled }, set: { enabled in
                        Task { await setCardBillReminders(enabled) }
                    })) {
                        SettingRow("Card bill reminders", subtitle: Self.reminderExplanation)
                    }
                    .accessibilityIdentifier("settings.cardBillReminders")
                    if let reminderError {
                        ErrorLine(text: reminderError)
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                            Link("Open notification settings", destination: url)
                        }
                    }
                }
                .listRowBackground(Tokens.card)
                Section("Appearance") {
                    Picker("Appearance", selection: $appearance) {
                        ForEach(Appearance.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("settings.appearance")
                    Text(appearance == .system ? "Follows the phone's light or dark setting." : "Stays \(appearance.title.lowercased()) whatever the phone uses.")
                        .font(Theme.Typography.rowSubtitle)
                        .foregroundStyle(Tokens.mutedForeground)
                }
                .listRowBackground(Tokens.card)
                Section("Privacy") {
                    Toggle(isOn: $app.appLockEnabled) {
                        SettingRow("App lock", subtitle: app.appLockEnabled
                                   ? "\(Self.unlockMethod) when you open the app."
                                   : "Off. The app opens without \(Self.unlockMethod).")
                    }
                    .onChange(of: app.appLockEnabled) { _, enabled in
                        if enabled {
                            let context = LAContext()
                            var error: NSError?
                            if !context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
                                app.appLockEnabled = false
                                lockError = "Set a device passcode to turn on app lock."
                            }
                        }
                    }
                    if let lockError { ErrorLine(text: lockError) }
                }
                .listRowBackground(Tokens.card)
                Section("About") {
                    SettingRow("Version", subtitle: app.health.map { "Server, revision \($0.revision)" } ?? "Server") {
                        Text(app.health?.version ?? "–").font(Theme.Typography.rowAmount).monospacedDigit().foregroundStyle(Tokens.foreground)
                    }
                    SettingRow("App version", subtitle: "This iPhone") {
                        Text(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "–")
                            .font(Theme.Typography.rowAmount).monospacedDigit().foregroundStyle(Tokens.foreground)
                    }
                    #if DEBUG
                    NavigationLink("Design gallery") { DesignGallery() }
                        .font(Theme.Typography.helper)
                        .foregroundStyle(Tokens.mutedForeground)
                    #endif
                }
                .listRowBackground(Tokens.card)
            }
            .scrollContentBackground(.hidden)
            .background { DesignBackdrop() }
            .listSectionSpacing(Theme.Spacing.group)
            .navigationDestination(for: Page.self) { page in
                switch page {
                case .capture: captureGuide
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Close") { dismiss() } } }
            .task { await app.refreshHealth() }
            .task { await loadCaptureSenders(); await refreshNotificationStatus() }
        }
    }

    /// Indian bank alerts carry at least one; SBI's UPI debit names no currency, so the verbs stay in.
    static let captureWords = ["debited", "credited", "spent", "INR", "Rs."]

    /// For Shortcuts' Describe a shortcut box. It repeats `captureWords` and names the App Intent and its parameters exactly as `CaptureBankMessageIntent` does.
    static let setupPrompt = "When I receive a message that contains \"debited\", \"credited\", \"spent\", \"INR\" or \"Rs.\", run Worthnook's Capture Bank Message action. Set Message text to the message's Content and Sender to the message's Sender. Run it without asking and without a notification."

    static let reminderExplanation = "A notification at 9:00, three days before a card bill is due. It says if the payment is covered or short. Made on this phone."

    /// The device's own word, so the subtitle never promises Face ID on a Touch ID phone.
    private static var unlockMethod: String {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default: return "the passcode"
        }
    }

    private var signedInAs: String {
        guard let me = app.me else { return "Logged in" }
        return "Logged in as \(me.name) (@\(me.username))"
    }

    private var captureState: String {
        let senders: String
        if captureHistoryError != nil {
            senders = "History unavailable"
        } else if captureSenders.isEmpty {
            senders = "No messages yet"
        } else {
            senders = captureSenders.count == 1 ? "1 sender" : "\(captureSenders.count) senders"
        }
        return "\(senders) · Notifications \(notificationStatus == .authorized ? "on" : "off")"
    }

    private var captureGuide: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 32) {
                CaptureStatusRow()
                setUpOnce
                VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                    SectionHeader(title: "Bank message notifications")
                    Text("Get a notification when the server cannot read a bank message.")
                        .font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(notificationStatus == .authorized ? "Notifications enabled" : "Notifications not enabled")
                        .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    if notificationStatus == .notDetermined {
                        Button { Task { await requestNotifications() } } label: {
                            Text("Enable notifications").frame(maxWidth: .infinity)
                        }
                        .buttonStyle(SecondaryButtonStyle())
                    } else if notificationStatus != .authorized,
                              let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                        Link("Open notification settings", destination: url).font(Theme.Typography.bodyCopy)
                    }
                    if let notificationError { ErrorLine(text: notificationError) }
                }
                VStack(alignment: .leading, spacing: 0) {
                    SectionHeader(title: "Shortcuts automation").padding(.bottom, Theme.Spacing.grid * 2)
                    Text("iOS does not let an app read messages. One shortcut sends Worthnook each message that contains a word below.")
                        .font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, Theme.Spacing.cardInner)
                    Rule()
                    captureStep(1, "In Shortcuts, tap +, then Edit.")
                    captureStep(2, "Tap Automation, then Message. Change Sender to Message and type the first word.")
                    captureStep(3, "Repeat step 2 for each word. Keep Confirm Before Run off.")
                    captureStep(4, "Add Capture Bank Message. Set Message text to Shortcut Input. Tap it, set Type to Message, then choose Content.")
                    captureStep(5, "Set Sender to Shortcut Input the same way, then choose Sender.")
                    captureStep(6, "Ask someone to text you \"Worthnook test debited\". Worthnook says it was not a bank transaction. Then turn Show When Run off.")
                }
                Text("A message with two of these words books once, even if it is sent twice. On iOS 26, make one personal automation for each word.")
                    .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
                VStack(alignment: .leading, spacing: 0) {
                    SectionHeader(title: "Recent senders").padding(.bottom, Theme.Spacing.grid * 2)
                    Rule()
                    if captureSenders.isEmpty {
                        UnavailableValue(reason: captureHistoryError ?? "No bank senders captured yet.")
                            .font(Theme.Typography.bodyCopy)
                            .padding(.vertical, Theme.Spacing.cardInner)
                    } else {
                        ForEach(captureSenders.keys.sorted(), id: \.self) { sender in
                            if let fetchedAt = captureSenders[sender] {
                                SummaryRow(sender, subtitle: "Last message " + Date(timeIntervalSince1970: Double(fetchedAt) / 1_000)
                                    .formatted(.relative(presentation: .named))) { EmptyView() }
                            }
                        }
                    }
                    Text("Message text is stored on your household server and every user can see it. The server discards OTPs and messages that are not transactions.")
                        .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, Theme.Spacing.cardInner)
                }
            }
            .padding(Theme.Spacing.gutter)
        }
        .background { DesignBackdrop() }
        .task { await loadCaptureSenders(); await refreshNotificationStatus() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await refreshNotificationStatus() } }
        }
        .navigationTitle("Capture setup")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// iOS will not let an app create the Message automation, so this makes the one manual step short.
    private var setUpOnce: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
            SectionHeader(title: "Set it up once")
            Text("Open Shortcuts, then follow the steps below. Copy each word when the step asks for it.")
                .font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.foreground)
                .fixedSize(horizontal: false, vertical: true)
            // Apple documents no link to the Automation tab, so this opens Shortcuts itself.
            if let shortcuts = URL(string: "shortcuts://") {
                Link(destination: shortcuts) { Text("Open Shortcuts").frame(maxWidth: .infinity) }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityIdentifier("capture.openShortcuts")
            }
            Button(action: copyNextWord) {
                Text(copyLabel).frame(maxWidth: .infinity)
            }
            .buttonStyle(SecondaryButtonStyle())
            .accessibilityIdentifier("capture.copyNextWord")
            FlowChips(words: Self.captureWords, copied: copiedWords)
            Button {
                UIPasteboard.general.string = Self.setupPrompt
                promptCopied = true
            } label: {
                Text(promptCopied ? "Setup prompt copied" : "Copy setup prompt").frame(maxWidth: .infinity)
            }
            .buttonStyle(SecondaryButtonStyle())
            .accessibilityIdentifier("capture.copyPrompt")
            Text("With Apple Intelligence, paste it into Describe a shortcut. Check the result against the steps below before you save it.")
                .font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var copyLabel: String {
        let words = Self.captureWords
        guard copiedWords < words.count else { return "All \(words.count) words copied. Start again" }
        return "Copy next word: \"\(words[copiedWords])\" (\(copiedWords + 1) of \(words.count))"
    }

    private func copyNextWord() {
        let words = Self.captureWords
        if copiedWords >= words.count { copiedWords = 0; return }
        UIPasteboard.general.string = words[copiedWords]
        copiedWords += 1
    }

    private func captureStep(_ number: Int, _ text: String) -> some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner) {
                Text(number.formatted())
                    .font(Theme.Typography.rowAmount)
                    .monospacedDigit()
                    .foregroundStyle(Tokens.mutedForeground)
                    .frame(minWidth: 20, alignment: .leading)
                    .accessibilityHidden(true)
                Text(text)
                    .font(Theme.Typography.bodyCopy)
                    .foregroundStyle(Tokens.foreground)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, Theme.Spacing.cardInner)
            .frame(minHeight: Theme.Spacing.rowMinHeight)
            Rule()
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Step \(number). \(text)")
    }

    private func setCardBillReminders(_ enabled: Bool) async {
        reminderError = await app.setCardBillReminders(enabled) ? nil
            : "Notifications are off for Worthnook. Turn them on in Settings."
    }

    private func signOut() async {
        // The sheet outlives the tab view it came from, so it closes itself rather than sit over sign-in.
        do { try await app.signOut(); signOutError = nil; dismiss() }
        catch { signOutError = AppModel.message(for: error) }
    }

    private func refreshNotificationStatus() async {
        notificationStatus = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    private func requestNotifications() async {
        do {
            _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
            await refreshNotificationStatus()
        } catch { notificationError = error.localizedDescription }
    }

    private func loadCaptureSenders() async {
        do {
            var latest: [String: Int] = [:]
            let page = try await app.client.captures(
                status: ["pending", "unreadable", "linked", "confirmed"], limit: 100)
            for capture in page.captures {
                latest[capture.sender] = max(latest[capture.sender] ?? capture.receivedAt, capture.receivedAt)
            }
            captureSenders = latest
            captureHistoryError = nil
        } catch {
            captureHistoryError = "Capture history unavailable: \(AppModel.message(for: error))"
        }
    }
}

/// A settings row: what it is, then its current state in one muted line.
private struct SettingRow<Trailing: View>: View {
    let title: String
    var subtitle: String?
    @ViewBuilder let trailing: Trailing

    init(_ title: String, subtitle: String? = nil, @ViewBuilder trailing: () -> Trailing = { EmptyView() }) {
        self.title = title
        self.subtitle = subtitle
        self.trailing = trailing()
    }

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At accessibility sizes the value moves under the words so neither truncates.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
            : AnyLayout(HStackLayout(spacing: Theme.Spacing.cardInner))
        layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
                if let subtitle {
                    Text(subtitle).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            trailing
        }
        .frame(minHeight: 44)
    }
}

private struct ErrorLine: View {
    let text: String
    var body: some View {
        Text(text)
            .font(Theme.Typography.rowSubtitle)
            .foregroundStyle(Tokens.destructive)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The trigger words as chips; the ones already copied carry a check.
private struct FlowChips: View {
    let words: [String]
    let copied: Int

    var body: some View {
        // One row when it fits; a column at large text sizes, so no chip is cut off.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Theme.Spacing.grid * 2) { chips }
            VStack(alignment: .leading, spacing: Theme.Spacing.grid * 2) { chips }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(copied) of \(words.count) words copied")
    }

    private var chips: some View {
        ForEach(Array(words.enumerated()), id: \.offset) { index, word in
            ChipLabel(title: index < copied ? "\(word) ✓" : word, selected: index < copied)
        }
    }
}

/// When the last bank message reached the server. It loads its own figures: a pushed page does not follow its parent's state.
private struct CaptureStatusRow: View {
    @Environment(AppModel.self) private var app
    @State private var capture: Standing.CaptureHealth?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let capture {
                SettingRow("Last bank message", subtitle: capture.lastReceivedAt.map {
                    Date(timeIntervalSince1970: Double($0) / 1_000).formatted(.relative(presentation: .named))
                } ?? "None has arrived yet") {
                    StatusPill(text: GlanceWording.captureStatus(capture), tone: capture.state == .active ? .onTrack : .behind)
                }
                Rule()
            }
        }
        .accessibilityIdentifier("capture.status")
        .task { capture = try? await app.client.standing().capture }
    }
}
