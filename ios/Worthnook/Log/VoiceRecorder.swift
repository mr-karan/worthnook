import AVFoundation
import Foundation
import Observation

/// The file is deleted when the recording stops or is cancelled, so the only
/// copy is the one in memory that the Log sheet sends to the server.
@MainActor @Observable
final class VoiceRecorder {
    enum StartFailure: Error { case denied, unavailable, cancelled }

    /// Stays under the server's 60-second limit.
    static let maxSeconds: TimeInterval = 55

    private(set) var level: Double = 0
    private(set) var elapsed: TimeInterval = 0
    var onLimit: (() -> Void)?

    private var recorder: AVAudioRecorder?
    private var fileURL: URL?
    private var meter: Task<Void, Never>?
    /// Bumped by `cancel()`, so a start still waiting on the permission prompt never opens the mic.
    private var generation = 0

    func start() async throws(StartFailure) {
        #if DEBUG
        if let fixture = Self.fixtureURL {
            fileURL = fixture
            startMeter()
            return
        }
        #endif
        let started = generation
        let allowed = await AVAudioApplication.requestRecordPermission()
        guard started == generation else { throw .cancelled }
        guard allowed else { throw .denied }
        let url = FileManager.default.temporaryDirectory.appending(path: "voice-note-\(UUID().uuidString).m4a")
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 32_000,
        ]
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .spokenAudio)
            try session.setActive(true)
            let recorder = try AVAudioRecorder(url: url, settings: settings)
            recorder.isMeteringEnabled = true
            guard recorder.record() else { throw StartFailure.unavailable }
            self.recorder = recorder
            fileURL = url
        } catch {
            try? FileManager.default.removeItem(at: url)
            deactivate()
            throw .unavailable
        }
        startMeter()
    }

    func stop() -> (audio: Data, seconds: TimeInterval)? {
        let seconds = recorder?.currentTime ?? elapsed
        recorder?.stop()
        let audio = fileURL.flatMap { try? Data(contentsOf: $0) }
        finish()
        return audio.map { ($0, seconds) }
    }

    func cancel() {
        generation += 1
        recorder?.stop()
        finish()
    }

    private func startMeter() {
        elapsed = 0
        let started = Date()
        meter = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if let recorder = self.recorder {
                    recorder.updateMeters()
                    self.level = max(0, min(1, (Double(recorder.averagePower(forChannel: 0)) + 50) / 50))
                } else {
                    self.level = 0.5 + 0.4 * sin(Date().timeIntervalSince(started) * 6)
                }
                self.elapsed = Date().timeIntervalSince(started)
                if self.elapsed >= Self.maxSeconds {
                    self.onLimit?()
                    return
                }
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
    }

    private func finish() {
        meter?.cancel()
        meter = nil
        level = 0
        if let recorder {
            recorder.deleteRecording()
            self.recorder = nil
            deactivate()
        }
        fileURL = nil
    }

    private func deactivate() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    #if DEBUG
    /// `-voiceNoteFixture <path>` replays a recorded file, for a Simulator with no microphone.
    private static var fixtureURL: URL? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "-voiceNoteFixture"), index + 1 < arguments.count else { return nil }
        return URL(filePath: arguments[index + 1])
    }
    #endif
}
