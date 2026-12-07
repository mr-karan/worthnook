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
