import SwiftUI
import WorthnookKit

enum CaptureMode: String, Identifiable {
    case receipt, voice, nearby
    var id: Self { self }
}

struct LogAccessory: View {
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement
    @Environment(\.dynamicTypeSize) private var typeSize
    let log: (CaptureMode?) -> Void

    var body: some View {
        HStack(spacing: 0) {
            Button { log(nil) } label: {
                Label(placement == .inline ? "Log" : "New transaction", systemImage: "plus.circle.fill")
                    .labelStyle(.titleAndIcon)
                    .font(Theme.Typography.bodyEmphasis)
                    .foregroundStyle(Tokens.primary)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .accessibilityIdentifier("log.accessory")
            if placement != .inline && !typeSize.isAccessibilitySize {
                Button { log(.receipt) } label: { Image(systemName: "photo").frame(width: 44, height: 44) }
                    .accessibilityLabel("Read a receipt")
                    .accessibilityIdentifier("log.receipt")
                Button { log(.voice) } label: { Image(systemName: "waveform").frame(width: 44, height: 44) }
                    .accessibilityLabel("Dictate a transaction")
                    .accessibilityIdentifier("log.voice")
            }
        }
        .buttonStyle(.plain)
        .padding(.leading, Theme.Spacing.gutter)
        .padding(.trailing, Theme.Spacing.grid)
    }
}
