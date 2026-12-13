import AppIntents
import SwiftUI
import WidgetKit
import WorthnookKit

@main
struct WorthnookWidgets: WidgetBundle {
    var body: some Widget {
        ReadyToAssignWidget()
        CategoryLeftWidget()
        ShoppingWidget()
        LogExpenseControl()
        DictateExpenseControl()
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
        .description("Open Quick Log in Worthnook.")
    }
}

private struct DictateExpenseControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "WorthnookDictateExpense") {
            ControlWidgetButton(action: DictateExpenseIntent()) {
                Label("Dictate Expense", systemImage: "waveform")
            }
        }
        .displayName("Dictate Expense")
        .description("Say a payee and amount, then review the draft.")
    }
}
