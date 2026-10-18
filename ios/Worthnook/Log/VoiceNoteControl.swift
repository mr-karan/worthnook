import SwiftUI
import WorthnookKit

enum VoicePhase: Equatable {
    case idle
    /// `held` is true while a finger holds the mic; false after a VoiceOver or
    /// Shortcuts start, where a tap ends the note.
    case recording(held: Bool)
    case sending
}

struct VoiceNoteControl: View {
    let phase: VoicePhase
    let level: Double
    let elapsed: TimeInterval
    let onPress: () -> Void
    let onRelease: (_ cancelled: Bool) -> Void
    let onToggle: () -> Void
    let onCancel: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .largeTitle) private var diameter: CGFloat = 84
    @State private var pressing = false
    @State private var dragAway = false

    private static let cancelDistance: CGFloat = 90

    var body: some View {
        VStack(spacing: Theme.Spacing.cardInner) {
            ZStack {
                if recording && !reduceMotion {
                    Circle()
                        .fill(Tokens.primary.opacity(0.18))
                        .frame(width: diameter, height: diameter)
                        .scaleEffect(1 + 0.55 * level)
                        .animation(.easeOut(duration: 0.08), value: level)
                        .accessibilityHidden(true)
                }
                mic
            }
            .frame(width: diameter * 1.6, height: diameter * 1.6)

            if recording && reduceMotion {
                ProgressView(value: level).tint(Tokens.primary).frame(maxWidth: 160).accessibilityHidden(true)
            }
            caption
        }
        .frame(maxWidth: .infinity)
        .sensoryFeedback(trigger: phase) { old, new in
            if case .recording = new, old == .idle { return .start }
            if case .recording = old { return .stop }
            return nil
        }
    }

    private var recording: Bool { if case .recording = phase { true } else { false } }

    private var mic: some View {
        Image(systemName: phase == .sending ? "ellipsis" : recording ? "waveform" : "mic.fill")
            .font(.system(size: diameter * 0.38, weight: .semibold))
            .symbolEffect(.variableColor.iterative, isActive: phase == .sending && !reduceMotion)
            .frame(width: diameter, height: diameter)
            .contentShape(Circle())
            .accessibilityHidden(true)
            .foregroundStyle(Tokens.primaryForeground)
            .chromeSurface(.circle, tint: dragAway ? Tokens.destructive : Tokens.primary, interactive: true)
            .scaleEffect(pressing && !reduceMotion ? 1.08 : 1)
            .animation(.snappy(duration: 0.15), value: pressing)
            .gesture(phase == .sending ? nil : hold)
            .accessibilityElement()
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel(recording ? "Stop and read voice note" : "Record voice note")
            .accessibilityHint(recording ? "Sends the recording to be transcribed." : "Starts recording. Activate again to stop.")
            .accessibilityValue(recording ? "Recording, \(Int(elapsed)) seconds" : phase == .sending ? "Transcribing" : "")
            .accessibilityAction { if phase != .sending { onToggle() } }
            .accessibilityAction(named: "Cancel recording") { if recording { onCancel() } }
            .accessibilityIdentifier("log.voice")
    }

    private var hold: some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                if !pressing { pressing = true; onPress() }
                dragAway = hypot(value.translation.width, value.translation.height) > Self.cancelDistance
            }
            .onEnded { _ in
                let cancelled = dragAway
                pressing = false
                dragAway = false
                onRelease(cancelled)
            }
    }

    @ViewBuilder private var caption: some View {
        switch phase {
        case .idle:
            Text("Hold to speak").font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
        case .sending:
            Text("Transcribing…").font(Theme.Typography.rowSubtitle).foregroundStyle(Tokens.mutedForeground)
                .accessibilityIdentifier("log.transcribing")
        case .recording(let held):
            HStack(spacing: Theme.Spacing.cardInner) {
                Text(Duration.seconds(elapsed).formatted(.time(pattern: .minuteSecond)))
                    .font(Theme.Typography.rowSubtitle.monospacedDigit())
                    .foregroundStyle(Tokens.foreground)
                    .accessibilityHidden(true)
                Text(dragAway ? "Release to discard" : held ? "Release to send. Drag away to discard." : "Tap the mic to send.")
                    .font(Theme.Typography.rowSubtitle)
                    .foregroundStyle(dragAway ? Tokens.destructive : Tokens.mutedForeground)
                    .accessibilityHidden(true)
                if !held {
                    Button("Cancel", role: .cancel, action: onCancel)
                        .accessibilityLabel("Cancel recording")
                        .accessibilityIdentifier("log.voiceCancel")
                }
            }
            .multilineTextAlignment(.center)
        }
    }
}
