import Charts
import SwiftUI
import WorthnookKit

// A category's colour index comes from the server's order, never from a row's financial meaning.
enum Theme {
    typealias Typography = DesignTypography
    enum Spacing {
        static let grid: CGFloat = 4
        static let gutter: CGFloat = 20
        static let group: CGFloat = 24
        static let cardInner: CGFloat = 12
        /// Every list row is at least this tall, with or without a subtitle, so a row never changes height as data arrives.
        static let rowMinHeight: CGFloat = 52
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

}

struct HeroFigure: View {
    @Environment(AppModel.self) private var app
    let minor: Int?
    let caption: String
    var loading = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.grid) {
            MoneyFigure(minor: minor ?? 0)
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

/// A summary figure, as on the web: light and tight, the minor digits smaller and muted, tabular so a new value keeps its width.
struct MoneyFigure: View {
    enum Size { case summary, header }
    @Environment(AppModel.self) private var app
    @ScaledMetric(relativeTo: .largeTitle) private var summarySize = 44
    @ScaledMetric(relativeTo: .title) private var headerSize = 34
    let minor: Int
    var size: Size = .summary
    var signed = false
    var moneyIn = false
    var tint: Color = Tokens.foreground
    var minorTint: Color = Tokens.mutedForeground

    var body: some View {
        // Money in carries "+", as it does in a list row.
        let text = moneyIn ? "+\(app.money.format(minor))" : signed ? app.money.formatSigned(minor) : app.money.format(minor)
        let points = size == .summary ? summarySize : headerSize
        let (major, fraction) = Self.split(text, minorDigits: app.money.minorDigits)
        Text("\(Text(major))\(Text(fraction).font(.system(size: points * 0.5, weight: .regular)).foregroundStyle(minorTint))")
            .font(.system(size: points, weight: .light))
            .tracking(-points * 0.03)
            .monospacedDigit()
            .foregroundStyle(tint)
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .accessibilityLabel(text)
    }

    static func split(_ text: String, minorDigits: Int) -> (String, String) {
        guard minorDigits > 0, let dot = text.lastIndex(of: ".") else { return (text, "") }
        return (String(text[..<dot]), String(text[dot...]))
    }
}

/// How a figure stands against its plan; the only reason a row may carry colour.
enum StatusTone {
    case onTrack, behind, over, neutral

    init(_ category: BudgetCategoryPlan) {
        switch category.status {
        case .overspent: self = .over
        // Card-only overspending is a warning: it is card debt and does not come out of Ready to Assign.
        case .overspentCard, .underfunded: self = .behind
        case .funded: self = .onTrack
        case .empty: self = .neutral
        }
    }

    var fill: Color {
        switch self {
        case .onTrack: Tokens.moneyInSoft
        case .behind: Tokens.warningSoft
        case .over: Tokens.moneyOutSoft
        case .neutral: Tokens.muted
        }
    }

    /// For a word or chart mark that stands without a fill.
    var ink: Color {
        switch self {
        case .onTrack: Tokens.positive
        case .behind: Tokens.warning
        case .over: Tokens.destructive
        case .neutral: Tokens.mutedForeground
        }
    }
}

/// The web's soft badge: status lives in the fill, the figure stays in the text colour.
struct StatusPill: View {
    let text: String
    let tone: StatusTone
    var symbol: String?

    var body: some View {
        HStack(spacing: Theme.Spacing.grid) {
            if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
            Text(text).monospacedDigit()
        }
        .font(Theme.Typography.rowAmount)
        .foregroundStyle(tone == .neutral ? Tokens.mutedForeground : Tokens.foreground)
        .lineLimit(1)
        .padding(.horizontal, 10)
        .padding(.vertical, Theme.Spacing.grid)
        .background(tone.fill, in: Capsule())
        .fixedSize()
    }
}

/// A list section header that pins opaque, so rows scroll under it and never show through.
struct ListSectionHeader: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    var detail: String?

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.Spacing.grid))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Theme.Spacing.cardInner))
        layout {
            Text(title).font(Theme.Typography.sectionHeader).foregroundStyle(Tokens.foreground)
            if !typeSize.isAccessibilitySize { Spacer(minLength: Theme.Spacing.grid) }
            if let detail {
                Text(detail).font(Theme.Typography.secondaryFigure).foregroundStyle(Tokens.mutedForeground)
            }
        }
        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
        .padding(.horizontal, Theme.Spacing.gutter)
        .padding(.top, Theme.Spacing.cardInner)
        .padding(.bottom, Theme.Spacing.grid * 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tokens.background)
        .overlay(alignment: .bottom) { Rule() }
        .listRowInsets(EdgeInsets())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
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

extension View {
    /// A list row on the gutter, with the same vertical rhythm and fill on every screen.
    func ledgerListRow() -> some View {
        listRowInsets(EdgeInsets(top: Theme.Spacing.grid, leading: Theme.Spacing.gutter,
                                 bottom: Theme.Spacing.grid, trailing: Theme.Spacing.gutter))
            .listRowBackground(Tokens.background)
            .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
    }
}

extension EnvironmentValues {
    @Entry var designOpaqueSurfaces = false
}

struct DesignBackdrop: View {
    var body: some View {
        Tokens.background.ignoresSafeArea()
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
        .frame(minHeight: Theme.Spacing.rowMinHeight)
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
            .foregroundStyle(Tokens.primary)
            .frame(width: 36, height: 36)
            .background(Tokens.moneyInSoft, in: .circle)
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
            .foregroundStyle(Tokens.primary)
            .frame(width: 36, height: 36)
            .background(Tokens.moneyInSoft, in: .circle)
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

/// Selection changes only the fill and the text colour, never the weight or padding, so a chip keeps its width.
struct ChipLabel: View {
    let title: String
    var selected = false

    var body: some View {
        Text(title)
            .font(Theme.Typography.chip.weight(.medium))
            .lineLimit(1)
            .padding(.horizontal, Theme.Spacing.cardInner)
            .padding(.vertical, 8)
            .foregroundStyle(selected ? Tokens.foreground : Tokens.mutedForeground)
            .background(selected ? Tokens.muted : Color.clear, in: Capsule())
            .overlay { Capsule().strokeBorder(selected ? Color.clear : Tokens.border) }
            .contentShape(Capsule())
            .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

struct Chip: View {
    let title: String
    var selected = false
    let action: () -> Void

    var body: some View {
        // The capsule stays its size; the frame around it is the 44 pt target.
        Button(action: action) { ChipLabel(title: title, selected: selected).frame(minHeight: 44).contentShape(Rectangle()) }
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
            // The symbol is a quiet marker; the words carry the message, so neither takes the accent colour.
            Image(systemName: symbol)
                .font(Theme.Typography.heroFigure)
                .foregroundStyle(Tokens.mutedForeground)
                .accessibilityHidden(true)
            Text(title).font(Theme.Typography.rowTitle).foregroundStyle(Tokens.foreground)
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
