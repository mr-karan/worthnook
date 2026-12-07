import SwiftUI
import WorthnookKit

// Motion for work the server is doing: soft, looping, gone the moment the answer arrives.
// Under Reduce Motion each piece holds still and the words carry the state.

/// Three dots that rise in turn, like someone typing.
struct ThinkingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var tint: Color = Tokens.mutedForeground

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<3, id: \.self) { index in
                Circle()
                    .fill(tint)
                    .frame(width: 6, height: 6)
                    .phaseAnimator(reduceMotion ? [0.0] : [0.0, 1.0]) { dot, phase in
                        dot.opacity(0.35 + 0.65 * phase).offset(y: -3 * phase)
                    } animation: { phase in
                        .easeInOut(duration: 0.42).delay(phase == 1 ? Double(index) * 0.14 : 0)
                    }
            }
        }
        .frame(height: 12)
        .accessibilityHidden(true)
    }
}

/// One line that says what the server is doing now.
struct WorkingLine: View {
    let text: String

    var body: some View {
        HStack(spacing: Theme.Spacing.grid * 2) {
            ThinkingDots()
            Text(text).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text)
    }
}

/// The rows a draft will fill, breathing while the server reads, so the form lands where the eye already is.
struct DraftPlaceholder: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var rows = ["Amount", "Payee", "Account", "Category", "Date"]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows, id: \.self) { row in
                HStack {
                    Text(row).font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                    Spacer(minLength: Theme.Spacing.grid)
                    Capsule().fill(Tokens.muted).frame(width: row == "Amount" ? 120 : 88, height: 12)
                }
                .frame(minHeight: Theme.Spacing.rowMinHeight)
                Rule()
            }
        }
        .phaseAnimator(reduceMotion ? [1.0] : [1.0, 0.45]) { content, opacity in
            content.opacity(opacity)
        } animation: { _ in .easeInOut(duration: 0.9) }
        .accessibilityHidden(true)
    }
}

/// The mic inside a text field: a quiet glyph at rest, a filled disc with a level ring while it listens.
struct InlineMicButton: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let listening: Bool
    let level: Double
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                if listening {
                    Circle()
                        .stroke(Tokens.primary.opacity(0.35), lineWidth: 2)
                        .scaleEffect(reduceMotion ? 1 : 1 + 0.45 * level)
                        .animation(.easeOut(duration: 0.08), value: level)
                    Circle().fill(Tokens.primary)
                }
                Image(systemName: listening ? "stop.fill" : "mic")
                    .font(Theme.Typography.symbol.weight(.semibold))
                    .foregroundStyle(listening ? Tokens.primaryForeground : Tokens.primary)
                    .contentTransition(.symbolEffect(.replace))
            }
            .frame(width: 36, height: 36)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(listening ? "Stop and read voice note" : "Speak the sentence")
        .accessibilityIdentifier("log.voice")
    }
}
