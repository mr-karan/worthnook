import SwiftUI
import WorthnookKit

/// Spending against what the category had this month, as the server decided it: green under, blue met, red over.
/// An overspent bar fills the track in red and ticks where 100% of the budget fell; it never grows past its track.
struct SpendBar: View {
    let spend: SpendProgress?

    var body: some View {
        if let spend, spend.state != .none {
            GeometryReader { proxy in
                let width = proxy.size.width
                ZStack(alignment: .leading) {
                    Capsule().fill(Tokens.muted)
                    Capsule().fill(fill).frame(width: width * fraction)
                    if let tick {
                        Rectangle()
                            .fill(Tokens.foreground)
                            .frame(width: 2, height: 9)
                            .offset(x: width * tick - 1)
                    }
                }
            }
            .frame(height: 5)
            .accessibilityHidden(true)
        }
    }

    private var fill: Color {
        switch spend?.state ?? .none {
        case .under, .none: Tokens.positive
        case .met: Tokens.met
        case .over: Tokens.destructive
        }
    }

    private var fraction: CGFloat {
        spend?.state == .over ? 1 : CGFloat(min(max(spend?.percent ?? 0, 0), 100)) / 100
    }

    /// Where the budget ended inside a full red track.
    private var tick: CGFloat? {
        guard spend?.state == .over, let percent = spend?.percent, percent > 0 else { return nil }
        return 100 / CGFloat(percent)
    }
}
