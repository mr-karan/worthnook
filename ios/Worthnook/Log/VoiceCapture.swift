import AVFoundation
import Speech
import SwiftUI
import WorthnookKit

/// A short, local recording. Only the editable transcript leaves this sheet.
struct VoiceCapture: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var recordingSessionActive = false
    @State private var recorder: AVAudioRecorder?
    @State private var transcriber: DictationTranscriber?
    @State private var error: String?
    @State private var needsDownload = false
    @State private var approvedDownload = false
    @State private var finished = false
    let receive: (String) -> Void

    var body: some View {
        NavigationStack {
            VStack(spacing: Theme.Spacing.gutter) {
                if let error {
                    Text(error).multilineTextAlignment(.center)
                } else if needsDownload {
                    Text("Download Apple’s dictation language for on-device voice entry?")
                        .multilineTextAlignment(.center)
                    Button("Download") { approvedDownload = true; needsDownload = false }.buttonStyle(.glassProminent)
                } else if recorder != nil && !finished {
                    Image(systemName: "waveform").font(.largeTitle).symbolEffect(.variableColor.iterative)
                        .foregroundStyle(Tokens.primary)
                    Text("Say an amount and payee, like “150 at Blue Tokai”.")
                        .multilineTextAlignment(.center)
                    Button("Finish", systemImage: "stop.fill") { finished = true }.buttonStyle(.glassProminent)
                        .accessibilityIdentifier("voice.finish")
                } else {
                    ProgressView(finished ? "Transcribing…" : approvedDownload ? "Installing dictation…" : "Preparing dictation…")
                }
            }
            .padding(Theme.Spacing.gutter)
            .navigationTitle("Voice entry")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .task(id: approvedDownload) { await prepare() }
        .task(id: finished) { if finished { await transcribe() } }
        .onChange(of: scenePhase) { if scenePhase == .background { stop(); dismiss() } }
        .onDisappear { stop() }
    }

    private func prepare() async {
        guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: .current) else {
            error = "On-device dictation isn’t available in this language. Type the amount and payee instead."
            return
        }
        let module = DictationTranscriber(locale: locale, preset: .phrase)
        transcriber = module
        do {
            if let download = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
                guard approvedDownload else { needsDownload = true; return }
                try await download.downloadAndInstall()
            }
            try Task.checkCancellation()
            guard await AVAudioApplication.requestRecordPermission() else {
                error = "Allow microphone access in Settings to dictate a transaction."
                return
            }
            try Task.checkCancellation()
            try await Self.setRecording(true)
            recordingSessionActive = true
            try Task.checkCancellation()
            let file = URL.temporaryDirectory.appending(path: "\(UUID()).caf")
            let audio = try AVAudioRecorder(url: file, settings: [
                AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000,
                AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
            ])
            recorder = audio
            guard audio.record(forDuration: 15) else { throw CocoaError(.fileWriteUnknown) }
            try await Task.sleep(for: .seconds(15))
            finished = true
        } catch is CancellationError {
            stop()
        } catch {
            stop()
            self.error = "Couldn’t start dictation. Check the microphone and dictation language in Settings."
        }
    }

    private func transcribe() async {
        guard let transcriber, let recorder else { return }
        recorder.stop()
        deactivate()
        defer { stop() }
        do {
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            let audio = try AVAudioFile(forReading: recorder.url)
            try await analyzer.start(inputAudioFile: audio, finishAfterFile: true)
            var words: [String] = []
            for try await result in transcriber.results where result.isFinal {
                words.append(String(result.text.characters))
            }
            try Task.checkCancellation()
            guard !words.isEmpty else { error = "No speech detected. Try again closer to the microphone."; return }
            receive(words.joined(separator: " "))
            dismiss()
        } catch {
            self.error = "Couldn’t read that recording. Type the amount and payee instead."
        }
    }

    private func stop() {
        recorder?.stop()
        recorder?.deleteRecording()
        recorder = nil
        deactivate()
    }

    private func deactivate() {
        guard recordingSessionActive else { return }
        recordingSessionActive = false
        Task { try? await Self.setRecording(false) }
    }

    // Audio session changes can block while another app releases the microphone.
    @concurrent private static func setRecording(_ active: Bool) async throws {
        let session = AVAudioSession.sharedInstance()
        if active { try session.setCategory(.record, mode: .measurement) }
        try session.setActive(active, options: active ? [] : .notifyOthersOnDeactivation)
    }
}
