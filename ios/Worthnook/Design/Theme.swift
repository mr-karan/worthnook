import Charts
import SwiftUI
import WorthnookKit

// All fills are generated web tokens. A category's index is stable in the caller's
// server-ordered collection, not derived from a transaction's financial meaning.
enum Theme {
    typealias Typography = DesignTypography
    enum Spacing {
        static let grid: CGFloat = 4
        static let gutter: CGFloat = 20
        static let group: CGFloat = 24
        static let cardInner: CGFloat = 12
    }

    static let radius: CGFloat = 20

    static func category(_ index: Int) -> Color {
        switch (index % 8 + 8) % 8 {
        case 0: Tokens.cat1
        case 1: Tokens.cat2
        case 2: Tokens.cat3
        case 3: Tokens.cat4
        case 4: Tokens.cat5
        case 5: Tokens.cat6
        case 6: Tokens.cat7
        default: Tokens.cat8
        }
    }

    enum Motion {
        static func smooth(reduceMotion: Bool) -> Animation {
            reduceMotion ? .easeInOut(duration: 0.16) : .smooth(duration: 0.38)
        }

        static func snappy(reduceMotion: Bool) -> Animation {
            reduceMotion ? .easeInOut(duration: 0.14) : .snappy(duration: 0.25)
        }

        static func stagger(_ index: Int, reduceMotion: Bool) -> Animation {
            reduceMotion ? .easeInOut(duration: 0.16) : .smooth(duration: 0.32).delay(min(Double(index), 6) * 0.04)
        }
    }
}

struct HeroFigure: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .largeTitle) private var figureSize = 52
    let minor: Int?
    let caption: String
    var loading = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Text(app.money.format(minor ?? 0))
                .font(.system(size: figureSize, weight: .light))
                .tracking(-1.2)
                .monospacedDigit()
                .foregroundStyle(Tokens.foreground)
                .fixedSize(horizontal: false, vertical: true)
                .contentTransition(reduceMotion ? .opacity : .numericText())
                .redacted(reason: loading || minor == nil ? .placeholder : [])
                .accessibilityLabel(minor.map(app.money.format) ?? "Amount loading")
            Text(caption)
                .font(Theme.Typography.heroCaption)
                .foregroundStyle(Tokens.mutedForeground)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

struct SectionHeader: View {
    let title: String
    var detail: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Eyebrow(title)
            Spacer(minLength: Theme.Spacing.grid)
            if let detail { Text(detail).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground) }
        }
        .accessibilityAddTraits(.isHeader)
    }
}

struct Eyebrow: View {
    let text: String
    var tint: Color = Tokens.mutedForeground

    init(_ text: String, tint: Color = Tokens.mutedForeground) {
        self.text = text
        self.tint = tint
    }

    var body: some View {
        // Display-only uppercase: VoiceOver and lookups keep the natural words.
        Text(text)
            .textCase(.uppercase)
            .font(Theme.Typography.eyebrow)
            .tracking(0.8)
            .foregroundStyle(tint)
    }
}

struct Rule: View {
    var body: some View {
        Rectangle().fill(Tokens.border).frame(height: 1 / 3).accessibilityHidden(true)
    }
}

struct CardSurface<Content: View>: View {
    @ViewBuilder let content: Content

    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        content
            .padding(.vertical, Theme.Spacing.cardInner)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .top) { Rule() }
    }
}

struct HeroCard<Content: View>: View {
    @ViewBuilder let content: Content

    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        content
            .padding(.vertical, Theme.Spacing.gutter)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension EnvironmentValues {
    @Entry var designOpaqueSurfaces = false
}

struct DesignBackdrop: View {
    // Flat, as on the web: colour carries meaning, never decoration.
    var body: some View {
        Tokens.background.ignoresSafeArea()
    }
}

struct CountFigure: View {
    @ScaledMetric(relativeTo: .largeTitle) private var figureSize = 64
    let text: String
    var tint: Color = Tokens.foreground

    // One line always: a figure that wraps reads as two numbers, so it
    // shrinks to fit instead.
    var body: some View {
        Text(text)
            .font(.system(size: figureSize, weight: .light))
            .tracking(-1.5)
            .monospacedDigit()
            .foregroundStyle(tint)
            .lineLimit(1)
            .minimumScaleFactor(0.4)
    }
}

struct LedgerRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    let subtitle: String
    let minor: Int
    var symbol: String = "circle.fill"
    var showIcon = true
    var amountKind: AmountText.Kind = .expense
    var provisional = false

    var body: some View {
        HStack(spacing: Theme.Spacing.cardInner) {
            if showIcon && !typeSize.isAccessibilitySize {
                Image(systemName: symbol)
                    .font(Theme.Typography.symbol)
                    .foregroundStyle(Tokens.mutedForeground)
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
            }
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
                    labels
                    amount
                }.frame(maxWidth: .infinity, alignment: .leading)
            } else {
                labels
                Spacer(minLength: Theme.Spacing.grid)
                amount
            }
        }
        .frame(minHeight: 52)
        .accessibilityElement(children: .combine)
    }
    private var labels: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            Text(title).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
            Text(subtitle).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
        }.lineLimit(typeSize.isAccessibilitySize ? nil : 1)
    }
    private var amount: some View {
        AmountText(minor: minor, kind: amountKind, provisional: provisional)
            .font(Theme.Typography.rowAmount)
    }
}

struct KindIcon: View {
    let kind: String
    var body: some View {
        let symbol = Self.symbol(for: kind)
        Image(systemName: symbol)
            .font(Theme.Typography.symbol)
            .foregroundStyle(Tokens.mutedForeground)
            .frame(width: 24, height: 24)
            .accessibilityLabel(kind.replacingOccurrences(of: "_", with: " "))
    }

    static func symbol(for kind: String) -> String {
        switch kind.lowercased() {
        case "capture", "sms": "message.fill"
        case "uncategorised", "uncategorized", "category": "tag"
        case "card payment", "card_payment", "credit", "credit_card", "card": "creditcard"
        case "transfer": "arrow.left.arrow.right"
        case "savings", "bank", "checking", "current": "building.columns"
        case "cash", "wallet": "wallet.pass"
        case "loan": "banknote"
        case "statement", "import": "doc.text"
        case "reconcile", "reconciliation": "checkmark.seal"
        case "manual": "hand.draw"
        case "mcp", "agent": "sparkle.magnifyingglass"
        default: "circle.grid.2x2"
        }
    }
}

struct CategoryIcon: View {
    let name: String

    var body: some View {
        Image(systemName: Self.symbol(for: name))
            .font(Theme.Typography.symbol)
            .foregroundStyle(Tokens.mutedForeground)
            .frame(width: 24, height: 24)
            .accessibilityHidden(true)
    }

    private static let table: [([String], String)] = [
        (["uncategor"], "questionmark.circle"),
        (["credit card", "card"], "creditcard"),
        (["grocer"], "basket"),
        (["coffee", "snack"], "cup.and.saucer"),
        (["dining", "food", "restaurant"], "fork.knife"),
        (["fuel", "petrol"], "fuelpump"),
        (["transport", "commut", "cab"], "bus"),
        (["travel", "holiday", "flight"], "airplane"),
        (["rent", "housing", "home"], "house"),
        (["utilit", "electric", "water", "gas"], "bolt"),
        (["mobile", "internet", "phone", "broadband"], "iphone"),
        (["cloth", "apparel"], "tshirt"),
        (["shop"], "bag"),
        (["health", "medical", "doctor", "pharma"], "heart.text.square"),
        (["insur"], "shield"),
        (["household", "help", "maid", "cook"], "hands.and.sparkles"),
        (["repair", "maintenance"], "wrench.and.screwdriver"),
        (["entertain", "movie"], "film"),
        (["educat", "school", "course", "book"], "book"),
        (["subscri"], "repeat"),
        (["fitness", "gym", "sport"], "dumbbell"),
        (["gift", "festival", "donation"], "gift"),
        (["child", "kid", "baby"], "figure.and.child.holdinghands"),
        (["pet"], "pawprint"),
        (["invest", "saving"], "chart.line.uptrend.xyaxis"),
        (["fee", "bank", "tax", "interest"], "building.columns"),
        (["income", "salary"], "arrow.down.left"),
        (["transfer"], "arrow.left.arrow.right"),
    ]

    static func symbol(for name: String) -> String {
        let lower = name.lowercased()
        return table.first { keys, _ in keys.contains(where: lower.contains) }?.1 ?? "tag"
    }
}

struct ChipLabel: View {
    let title: String
    var selected = false

    var body: some View {
        Text(title)
            .font(Theme.Typography.chip)
            .padding(.horizontal, Theme.Spacing.cardInner)
            .padding(.vertical, 8)
            .foregroundStyle(selected ? Tokens.background : Tokens.foreground)
            .background(selected ? Tokens.foreground : Color.clear, in: Capsule())
            .overlay { if !selected { Capsule().strokeBorder(Tokens.border) } }
            .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

struct Chip: View {
    let title: String
    var selected = false
    let action: () -> Void

    var body: some View {
        Button(action: action) { ChipLabel(title: title, selected: selected) }
            .buttonStyle(.plain)
    }
}

struct EmptyStateView: View {
    let symbol: String
    let title: String
    var hint: String? = nil
    var action: (() -> Void)?
    var actionTitle = "Try again"

    var body: some View {
        VStack(spacing: Theme.Spacing.cardInner) {
            Image(systemName: symbol)
                .font(Theme.Typography.heroFigure)
                .foregroundStyle(Tokens.primary)
                .accessibilityHidden(true)
            Text(title).font(Theme.Typography.bodyCopy).foregroundStyle(Tokens.mutedForeground)
                .multilineTextAlignment(.center)
            if let hint {
                Text(hint).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    .multilineTextAlignment(.center)
            }
            if let action { Button(actionTitle, action: action).buttonStyle(PrimaryButtonStyle()) }
        }
        .frame(maxWidth: .infinity)
        .padding(Theme.Spacing.group)
    }
}

struct ConfidencePill: View {
    let level: ConfidenceLevel

    var body: some View {
        Text(level.rawValue.capitalized)
            .font(Theme.Typography.helper)
            .foregroundStyle(level == .low ? Tokens.warning : Tokens.primary)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background((level == .low ? Tokens.warning : Tokens.primary).opacity(0.12), in: Capsule())
            .accessibilityLabel("\(level.rawValue.capitalized) confidence")
    }
}

struct InfoButton: View {
    let explanation: String
    @State private var presented = false

    var body: some View {
        Button { presented = true } label: {
            Image(systemName: "info.circle")
                .font(Theme.Typography.symbol)
                .foregroundStyle(Tokens.mutedForeground)
                .frame(minWidth: 44, minHeight: 44)
        }
        .accessibilityLabel("More information")
        .popover(isPresented: $presented) {
            Text(explanation)
                .font(Theme.Typography.bodyCopy)
                .foregroundStyle(Tokens.foreground)
                .padding(Theme.Spacing.gutter)
                .presentationCompactAdaptation(.popover)
        }
    }
}

enum ChartStyle {
    static func currencyLabel(_ minor: Int, money: MoneyFormatter) -> String { money.formatCompact(minor) }
}

struct MinimalCurrencyAxes: ViewModifier {
    let money: MoneyFormatter

    func body(content: Content) -> some View {
        content
            .chartXAxis {
                AxisMarks { _ in
                    AxisValueLabel().foregroundStyle(Tokens.mutedForeground)
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                        .foregroundStyle(Tokens.mutedForeground.opacity(0.2))
                    AxisValueLabel {
                        if let minor = value.as(Int.self) {
                            Text(ChartStyle.currencyLabel(minor, money: money))
                                .foregroundStyle(Tokens.mutedForeground)
                        } else if let minor = value.as(Double.self) {
                            Text(ChartStyle.currencyLabel(Int(minor.rounded()), money: money))
                                .foregroundStyle(Tokens.mutedForeground)
                        }
                    }
                }
            }
    }
}

extension View {
    func minimalCurrencyAxes(money: MoneyFormatter) -> some View {
        modifier(MinimalCurrencyAxes(money: money))
    }
}
