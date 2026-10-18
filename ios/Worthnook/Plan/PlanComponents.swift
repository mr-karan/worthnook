import SwiftUI
import WorthnookKit

/// The server's `status` as a colour. Card-only overspending is a warning,
/// because it is card debt and does not come out of Ready to Assign.
enum PlanStatusStyle {
    static func color(_ category: BudgetCategoryPlan) -> Color {
        switch category.status {
        case .overspent: return Tokens.destructive
        case .overspentCard, .underfunded: return Tokens.warning
        case .funded: return Tokens.positive
        case .empty: return Tokens.mutedForeground
        }
    }
}

/// The Available balance in the status colour. The status word goes to
/// VoiceOver with the amount, so colour is never the only signal.
struct AvailablePill: View {
    @Environment(AppModel.self) private var app
    let category: BudgetCategoryPlan
    var large = false

    var body: some View {
        let color = PlanStatusStyle.color(category)
        HStack(spacing: Theme.Spacing.grid) {
            if category.status == .overspentCard {
                Image(systemName: "creditcard").accessibilityHidden(true)
            }
            Text(app.money.formatSigned(category.availableCents)).monospacedDigit()
        }
        .font(large ? Theme.Typography.bodyEmphasis : Theme.Typography.rowAmount)
        .foregroundStyle(category.status == .empty ? Tokens.mutedForeground : color)
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(PlanWording.availableLabel(category)): \(app.money.formatSigned(category.availableCents)) available")
        .accessibilityIdentifier("plan.available.\(category.categoryName)")
    }
}

struct AmountPad: View {
    @Environment(AppModel.self) private var app
    @Binding var text: String
    @State private var fresh = true
    private let keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "delete"]

    var body: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: Theme.Spacing.grid * 2), count: 3),
                  spacing: Theme.Spacing.grid * 2) {
            ForEach(keys, id: \.self) { key in
                Button { press(key) } label: {
                    Group {
                        if key == "delete" { Image(systemName: "delete.left") }
                        else { Text(key) }
                    }
                    .font(.title3.weight(.medium))
                    .monospacedDigit()
                    .foregroundStyle(Tokens.foreground)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(Tokens.muted, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(key == "." && (app.money.minorDigits == 0 || text.contains(".")))
                .accessibilityLabel(key == "delete" ? "Delete" : key == "." ? "Decimal point" : key)
            }
        }
        .sensoryFeedback(.selection, trigger: text)
    }

    private func press(_ key: String) {
        if fresh { text = ""; fresh = false }
        switch key {
        case "delete":
            if !text.isEmpty { text.removeLast() }
        case ".":
            text = text.isEmpty ? "0." : text + "."
        default:
            if let dot = text.firstIndex(of: "."), text.distance(from: dot, to: text.endIndex) > app.money.minorDigits { return }
            text = text == "0" ? key : text + key
        }
    }
}

struct PlanFigure: View {
    @Environment(AppModel.self) private var app
    let title: String
    let minor: Int

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Text(title).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
            Text(app.money.formatSigned(minor))
                .font(Theme.Typography.rowAmount)
                .foregroundStyle(Tokens.foreground)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
