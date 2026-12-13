import AppIntents
import CoreSpotlight
import OSLog
import WorthnookKit

private let log = Logger(subsystem: "dev.mrkaran.worthnook", category: "glance")

/// Names only; a figure is read from the server when someone asks for it.
enum CategoryIndex {
    static func update(_ entities: [CategoryEntity]) async {
        do {
            try await CSSearchableIndex.default().deleteAppEntities(ofType: CategoryEntity.self)
            try await CSSearchableIndex.default().indexAppEntities(entities)
        } catch {
            log.error("Category index not updated: \(error.localizedDescription, privacy: .public)")
        }
        WorthnookShortcuts.updateAppShortcutParameters()
    }

    static func removeAll() async {
        try? await CSSearchableIndex.default().deleteAppEntities(ofType: CategoryEntity.self)
        WorthnookShortcuts.updateAppShortcutParameters()
    }
}

struct WorthnookShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: DictateExpenseIntent(), phrases: ["Dictate expense in \(.applicationName)"],
                    shortTitle: "Dictate Expense", systemImageName: "waveform")
        AppShortcut(intent: LogExpenseIntent(), phrases: ["Log expense in \(.applicationName)", "Add expense to \(.applicationName)"],
                    shortTitle: "Log Expense", systemImageName: "plus.circle")
        AppShortcut(intent: CategoryLeftIntent(), phrases: [
            "How much is left for \(\.$category) in \(.applicationName)",
            "What's left in \(\.$category) in \(.applicationName)",
            "How much is left in \(.applicationName)",
        ], shortTitle: "Category Left", systemImageName: "envelope")
        AppShortcut(intent: ReadyToAssignIntent(), phrases: ["Ready to assign in \(.applicationName)"],
                    shortTitle: "Ready to Assign", systemImageName: "tray.full")
    }
}
