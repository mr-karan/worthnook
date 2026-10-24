import SwiftUI
import WorthnookKit

struct BankMessageRequest: Identifiable {
    let id = UUID()
    var captureID: String?
}

struct ActivityScreen: View {
    @Environment(AppModel.self) private var app
    @State private var showingSettings = false
    @State private var couldNotRead: CouldNotReadCount?
    @State private var reload = 0
    @Binding var bankMessages: BankMessageRequest?
    let openImport: () -> Void

    var body: some View {
        NavigationStack {
            RegisterView(showsLargeTitle: true,
                         couldNotRead: couldNotRead.map { count in
                             CouldNotReadLine(count: count, money: app.money) { bankMessages = BankMessageRequest() }
                         },
                         reload: reload,
                         onRefresh: loadCouldNotRead)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Upload statement", systemImage: "doc.badge.arrow.up", action: openImport)
                            .accessibilityIdentifier("activity.import")
                    }
                }
                .sheet(isPresented: $showingSettings) { SettingsScreen() }
                .sheet(item: $bankMessages, onDismiss: {
                    reload += 1
                    Task { await loadCouldNotRead() }
                }) { request in
                    BankMessageSheet(firstCaptureID: request.captureID)
                }
                .task { await loadCouldNotRead() }
        }
    }

    private func loadCouldNotRead() async {
        await app.refreshWaitingBankMessages()
        guard let page = try? await app.client.captures() else { return }
        couldNotRead = page.captures.isEmpty ? nil : CouldNotReadCount(captures: page.captures, more: page.nextCursor != nil)
    }
}

struct CouldNotReadCount {
    let captures: [Capture]
    /// The server's page ended before the list did, so the count is a lower bound.
    let more: Bool
}

struct CouldNotReadLine: View {
    let count: CouldNotReadCount
    let money: MoneyFormatter
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner) {
                Text(text).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.foreground)
                Spacer(minLength: Theme.Spacing.grid)
                Text(count.captures.count == 1 && !count.more ? "Add it" : "Add them").font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.primary)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("activity.couldNotRead")
    }

    private var text: String { CaptureNoticeWording(money: money).summary(count.captures, more: count.more) }
}
