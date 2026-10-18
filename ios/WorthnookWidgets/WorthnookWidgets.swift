import AppIntents
import SwiftUI
import WidgetKit
import WorthnookKit

@main
struct WorthnookWidgets: WidgetBundle {
    var body: some Widget {
        ReadyToAssignWidget()
        CategoryLeftWidget()
        LogExpenseControl()
        LogWithVoiceControl()
    }
}

private struct LogExpenseControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "WorthnookLogExpense") {
            ControlWidgetButton(action: LogExpenseIntent()) {
                Label("Log Expense", systemImage: "plus.circle")
            }
        }
        .displayName("Log Expense")
        .description("Open Worthnook to confirm an expense.")
    }
}

private struct LogWithVoiceControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "WorthnookLogWithVoice") {
            ControlWidgetButton(action: LogWithVoiceIntent()) {
                Label("Log with Voice", systemImage: "mic")
            }
        }
        .displayName("Log with Voice")
        .description("Open Log listening for a spoken expense.")
    }
}
