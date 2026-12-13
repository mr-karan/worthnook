import ActivityKit
import SwiftUI
import WidgetKit
import WorthnookKit

struct ShoppingWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ShoppingActivity.self) { context in
            ShoppingView(context: context)
                .widgetURL(context.categoryURL)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.center) { ShoppingView(context: context) }
            } compactLeading: {
                Image(systemName: "basket.fill")
            } compactTrailing: {
                Text(context.isStale ? "Update" : context.state.available)
                    .privacySensitive().minimumScaleFactor(0.6).lineLimit(1)
            } minimal: {
                Image(systemName: context.isStale ? "arrow.clockwise" : "basket.fill")
            }
            .widgetURL(context.categoryURL)
        }
        .supplementalActivityFamilies([.small])
    }
}

private extension ActivityViewContext where Attributes == ShoppingActivity {
    var categoryURL: URL? { URL(string: "worthnook://plan?category=\(attributes.categoryId)") }
}

private struct ShoppingView: View {
    @Environment(\.activityFamily) private var family
    let context: ActivityViewContext<ShoppingActivity>

    var body: some View {
        let small = family == .small
        let layout = small ? AnyLayout(VStackLayout(alignment: .leading, spacing: 1)) : AnyLayout(HStackLayout())
        layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(context.state.name).font(.headline)
                if !small { Text("Updated \(context.state.checked, style: .time)").font(.caption).foregroundStyle(.secondary) }
            }
            if !small { Spacer() }
            Text(context.isStale ? "Open to refresh" : context.state.available)
                .font(small ? .body.bold() : .title2.bold()).monospacedDigit()
        }
        .lineLimit(1)
        .minimumScaleFactor(0.65)
        .privacySensitive()
        .padding(small ? 0 : 14)
    }
}
