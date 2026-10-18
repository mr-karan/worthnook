import SwiftUI
import LocalAuthentication
import UIKit
import UserNotifications
import WorthnookKit

struct SettingsScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var notificationStatus: UNAuthorizationStatus = .notDetermined
    @State private var notificationError: String?
    @State private var lockError: String?
    @State private var captureSenders: [String: Int] = [:]
    @State private var captureHistoryError: String?
    @State private var signOutError: String?
    @State private var reminderError: String?

    var body: some View {
        @Bindable var app = app
        NavigationStack {
            Form {
                Section {
                    Label(signedInAs, systemImage: "person.crop.circle")
                        .font(Theme.Typography.bodyEmphasis)
                        .foregroundStyle(Tokens.foreground)
                    Label { LabeledContent("Server", value: app.session?.server.serialized ?? "–").fixedSize(horizontal: false, vertical: true) } icon: {
                        Image(systemName: "network").foregroundStyle(Tokens.primary)
                    }
                    HStack {
                        Label { LabeledContent("Version", value: app.health?.version ?? "–") } icon: {
                            Image(systemName: "server.rack").foregroundStyle(Tokens.primary)
                        }
                        InfoButton(explanation: "Server revision: \(app.health?.revision ?? "unavailable")")
                    }
                    if let url = app.serverURL {
                        Link(destination: url.appendingPathComponent("app/settings")) { Label("Open household settings", systemImage: "arrow.up.right.square") }
                    }
                } header: {
                    Text("Household")
                } footer: {
                    Text("Accounts, rules and household settings are managed in the web client. Find Month start day under Advanced.")
                }
                .listRowBackground(Tokens.card)
                Section("Capture") {
                    NavigationLink {
                        captureGuide
                    } label: {
                        Label("Capture setup", systemImage: "message.fill")
                    }
                    .accessibilityIdentifier("settings.captureSetup")
                }
                .listRowBackground(Tokens.card)
                Section {
                    Toggle(isOn: Binding(get: { app.cardBillRemindersEnabled }, set: { enabled in
                        Task { await setCardBillReminders(enabled) }
                    })) {
                        Label("Card bill reminders", systemImage: "creditcard")
                    }
                    .accessibilityIdentifier("settings.cardBillReminders")
                    if let reminderError {
                        Text(reminderError).foregroundStyle(Tokens.destructive)
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                            Link("Open notification settings", destination: url)
                        }
                    }
                } header: {
                    Text("Reminders")
                } footer: {
                    Text("A notification at 9:00, three days before a card bill is due. It says if the payment is covered or short. Made on this phone.")
                }
                .listRowBackground(Tokens.card)
                Section {
                    Toggle(isOn: $app.appLockEnabled) {
                        Label("App lock", systemImage: "faceid")
                    }
                        .onChange(of: app.appLockEnabled) { _, enabled in
                            if enabled {
                                let context = LAContext()
                                var error: NSError?
                                if !context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) {
                                    app.appLockEnabled = false
                                    lockError = "Set a device passcode to enable app lock."
                                }
                            }
                        }
                    if let lockError { Text(lockError).foregroundStyle(Tokens.destructive) }
                } header: {
                    Text("Privacy")
                } footer: {
                    Text("App lock uses this phone's device authentication.")
                }
                .listRowBackground(Tokens.card)
                Section("About") {
                    LabeledContent("App version", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "–")
                    #if DEBUG
                    NavigationLink("Design gallery") { DesignGallery() }
                        .font(Theme.Typography.helper)
                        .foregroundStyle(Tokens.mutedForeground)
                    #endif
                }
                .listRowBackground(Tokens.card)
                Section {
                    Button(role: .destructive) { Task { await signOut() } } label: {
                        Text(app.signingOut ? "Signing out…" : "Sign out").foregroundStyle(Tokens.destructive)
                    }
                    .disabled(app.signingOut)
                    if let signOutError { Text(signOutError).foregroundStyle(Tokens.destructive) }
                }
                .listRowBackground(Tokens.card)
            }
            .scrollContentBackground(.hidden)
            .background { DesignBackdrop() }
            .listSectionSpacing(Theme.Spacing.group)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Close") { dismiss() } } }
            .task { await app.refreshHealth() }
        }
    }

    private var signedInAs: String {
        guard let me = app.me else { return "Signed in" }
        return "Signed in as \(me.name) (@\(me.username))"
    }

    private var captureGuide: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.group) {
                CardSurface {
                    VStack(alignment: .leading, spacing: Theme.Spacing.cardInner) {
                        SectionHeader(title: "Bank message notifications")
                        Text("Get notified when the server cannot read a bank message.")
                        Text(notificationStatus == .authorized ? "Notifications enabled" : "Notifications not enabled")
                            .foregroundStyle(Tokens.mutedForeground)
                        if notificationStatus == .notDetermined {
                            Button("Enable notifications") { Task { await requestNotifications() } }
                        } else if notificationStatus != .authorized,
                                  let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                            Link("Open notification settings", destination: url)
                        }
                        if let notificationError { Text(notificationError).foregroundStyle(Tokens.destructive) }
                    }
                }
                SectionHeader(title: "Shortcuts automation")
                CardSurface {
                    VStack(alignment: .leading, spacing: 18) {
                        captureStep(1, "Create a personal automation for each bank sender.")
                        captureStep(2, "Choose Message. Filter by sender or message content.")
                        captureStep(3, "Turn Run Immediately on. Turn Notify When Run off.")
                        captureStep(4, "Add Capture Bank Message with Shortcut Input's Sender and Content.")
                    }
                }
                SectionHeader(title: "Recent senders")
                CardSurface {
                    if captureSenders.isEmpty {
                        UnavailableValue(reason: captureHistoryError ?? "No bank senders captured yet.")
                    } else {
                        VStack(spacing: 16) {
                            ForEach(captureSenders.keys.sorted(), id: \.self) { sender in
                                if let fetchedAt = captureSenders[sender] {
                                    LabeledContent(sender, value: Date(timeIntervalSince1970: Double(fetchedAt) / 1_000)
                                        .formatted(.relative(presentation: .named)))
                                }
                            }
                        }
                    }
                }
                InfoButton(explanation: "Message text is stored on your household server and visible to every user. OTPs and messages that are not transactions are discarded.")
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

    private func captureStep(_ number: Int, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Text(number.formatted())
                .font(Theme.Typography.bodyEmphasis)
                .foregroundStyle(Tokens.primary)
                .frame(width: 30, height: 30)
                .background(Tokens.primary.opacity(0.12), in: Circle())
                .accessibilityHidden(true)
            Text(text).font(Theme.Typography.bodyCopy)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Step \(number). \(text)")
    }

    private func setCardBillReminders(_ enabled: Bool) async {
        reminderError = await app.setCardBillReminders(enabled) ? nil
            : "Notifications are off for Worthnook. Turn them on in Settings."
    }

    private func signOut() async {
        do { try await app.signOut(); signOutError = nil }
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
                status: ["pending", "draft", "unreadable", "linked", "confirmed"], limit: 100)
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
