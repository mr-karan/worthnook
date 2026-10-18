import SwiftUI
import WorthnookKit

/// Opens the bank messages the server could not book, starting at `captureID` when one is named.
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
                             CouldNotReadLine(count: count) { bankMessages = BankMessageRequest() }
                         },
                         reload: reload,
                         onRefresh: loadCouldNotRead)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { Button("Settings", systemImage: "gear") { showingSettings = true } }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Upload a statement", systemImage: "doc.badge.arrow.up", action: openImport)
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
        guard let page = try? await app.client.captures() else { return }
        couldNotRead = page.captures.isEmpty ? nil : CouldNotReadCount(count: page.captures.count, more: page.nextCursor != nil)
    }
}

struct CouldNotReadCount: Equatable {
    let count: Int
    /// The server's page ended before the list did, so `count` is a lower bound.
    let more: Bool
}

/// One quiet line above the register while some bank messages are not in the ledger.
struct CouldNotReadLine: View {
    let count: CouldNotReadCount
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner) {
                Text(text).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.foreground)
                Spacer(minLength: Theme.Spacing.grid)
                Text(count.count == 1 && !count.more ? "Add it" : "Add them").font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.primary)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("activity.couldNotRead")
    }

    private var text: String {
        let number = "\(count.count)\(count.more ? "+" : "")"
        return count.count == 1 && !count.more ? "1 bank message could not be read" : "\(number) bank messages could not be read"
    }
}
