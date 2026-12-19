import Accelerate
import AVFoundation
import Foundation
import Speech

enum DictationPhase {
    case requesting, authorized, recording, finishing

    func receiving(_ command: String) -> Self? {
        switch (self, command) {
        case (.authorized, "start"): .recording
        case (.recording, "finish"): .finishing
        default: nil
        }
    }
}

enum DictationError: String, Error {
    case microphone, permission, unavailable, empty, failed, timeout
    case tooLong = "too-long"

    static func recognition(_ error: NSError) -> Self {
        switch (error.domain, error.code) {
        case ("kLSRErrorDomain", 102), ("kLSRErrorDomain", 201), ("kLSRErrorDomain", 300): .unavailable
        case ("kAFAssistantErrorDomain", 1110): .empty
        case ("kAFAssistantErrorDomain", 1700): .permission
        default: .failed
        }
    }
}

// One process per dictation or explicitly started Drive session. PCM stays
// inside the native capture and Speech pipeline.
final class Dictation {
    private let output = Output()
    private let continuous: Bool
    private var drive: DriveDictation?
    private var phase = DictationPhase.requesting
    private var engine: AVAudioEngine?
    private var recognizer: SFSpeechRecognizer?
    private var task: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var lastText = ""
    private var lastLevel = ContinuousClock.now

    private init(continuous: Bool) {
        self.continuous = continuous
    }

    static func identifier(_ language: String) -> String {
        let locales = ["zh": "zh-CN", "en": "en-US", "ja": "ja-JP", "ko": "ko-KR",
                       "ru": "ru-RU", "th": "th-TH", "hi": "hi-IN"]
        return locales[language.lowercased()] ?? language.replacingOccurrences(of: "_", with: "-")
    }

    static func run(mode: String, language: String) -> Never {
        guard ["--dictate", "--drive", "--speech-status"].contains(mode), language.utf8.count <= 32 else { _exit(1) }
        let session = Dictation(continuous: mode == "--drive")
        let usage = ["NSSpeechRecognitionUsageDescription", "NSMicrophoneUsageDescription"].allSatisfy {
            guard let purpose = Bundle.main.object(forInfoDictionaryKey: $0) as? String else { return false }
            return !purpose.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        let id = identifier(language)
        let locale = Locale(identifier: id)
        let supported = SFSpeechRecognizer.supportedLocales().first {
            $0.language.languageCode == locale.language.languageCode && $0.region == locale.region
        }
        let mic = AVCaptureDevice.authorizationStatus(for: .audio)
        if mode == "--speech-status" {
            session.output.send(["microphone": mic.rawValue, "speech": SFSpeechRecognizer.authorizationStatus().rawValue,
                                 "usage": usage, "locale": id, "supported": supported != nil])
            _exit(0)
        }
        guard let supported, usage else { session.fail(.unavailable) }
        guard mic == .authorized else { session.fail(.microphone) }

        let parent = getppid()
        let watchdog = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
        watchdog.schedule(deadline: .now(), repeating: .milliseconds(200))
        watchdog.setEventHandler {
            if parent <= 1 || getppid() != parent || Lifetime.detached() { _exit(0) }
        }
        watchdog.resume()
        DispatchQueue(label: "kundive.dictation").async { session.listen(locale: supported) }
        session.timeout(.requesting, seconds: 60)
        // The system prompt can steal focus. Main must confirm focus again
        // after authorization before any input node is opened.
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else { session.fail(.permission) }
                session.phase = .authorized
                session.output.send(["type": "authorized"])
                session.timeout(.authorized, seconds: 5)
            }
        }
        withExtendedLifetime(watchdog) { dispatchMain() }
    }

    private func listen(locale: Locale) {
        var line = [UInt8]()
        var byte: UInt8 = 0
        while true {
            let count = Darwin.read(STDIN_FILENO, &byte, 1)
            if count < 0 && errno == EINTR { continue }
            guard count == 1 else { _exit(0) }
            if byte == 10 {
                let command = String(decoding: line, as: UTF8.self)
                guard command == "start" || (!continuous && command == "finish") else { _exit(0) }
                DispatchQueue.main.async {
                    guard let next = self.phase.receiving(command) else { self.fail(.failed) }
                    self.phase = next
                    if next == .recording { self.start(locale) }
                    else { self.finish() }
                }
                line.removeAll(keepingCapacity: true)
            } else {
                guard line.count < 6 else { _exit(0) }
                line.append(byte)
            }
        }
    }

    private func timeout(_ expected: DictationPhase, seconds: Int) {
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(seconds)) {
            guard self.phase == expected else { return }
            if expected == .recording { self.fail(self.continuous ? .timeout : .tooLong) }
            self.fail(.unavailable)
        }
    }

    private func start(_ locale: Locale) {
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { fail(.microphone) }
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else { fail(.permission) }
        guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else { fail(.unavailable) }
        self.recognizer = recognizer
        recognizer.queue = .main
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { fail(.unavailable) }
        if continuous {
            let stream = DriveDictation(recognizer: recognizer, output: output, fail: fail)
            drive = stream
            stream.install(input: input, format: format)
        } else {
            installSingle(input: input, format: format, recognizer: recognizer)
        }
        self.engine = engine
        engine.prepare()
        do { try engine.start() } catch { fail(.unavailable) }
        _ = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine,
                                                    queue: .main) { _ in
            if self.phase == .recording { self.fail(.unavailable) }
        }
        output.send(["type": "ready"])
        timeout(.recording, seconds: continuous ? 300 : 55)
    }

    private func installSingle(input: AVAudioInputNode, format: AVAudioFormat, recognizer: SFSpeechRecognizer) {
        let request = SFSpeechAudioBufferRecognitionRequest()
        self.request = request
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        task = recognizer.recognitionTask(with: request) { result, error in
            if let error { self.fail(.recognition(error as NSError)) }
            guard let result else { self.fail(.failed) }
            self.transcript(result.bestTranscription.formattedString, final: result.isFinal)
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
            guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
            var rms: Float = 0
            vDSP_rmsqv(samples, vDSP_Stride(buffer.stride), &rms, vDSP_Length(buffer.frameLength))
            let level = rms.isFinite ? min(1, rms * 8) : 0
            DispatchQueue.main.async {
                guard self.phase == .recording, ContinuousClock.now - self.lastLevel >= .milliseconds(75) else { return }
                self.lastLevel = .now
                self.output.send(["type": "level", "level": level])
            }
        }
    }

    private func finish() {
        stopCapture()
        task?.finish()
        timeout(.finishing, seconds: 6)
    }

    private func stopCapture() {
        guard let engine else { return }
        self.engine = nil
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
    }

    static func normalized(_ text: String) throws -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.utf16.count <= 4000 else { throw DictationError.tooLong }
        return trimmed
    }

    private func transcript(_ text: String, final: Bool) {
        guard let value = try? Self.normalized(text) else { fail(.tooLong) }
        if final {
            guard !value.isEmpty else { fail(.empty) }
            stopCapture()
            output.send(["type": "final", "text": value])
            _exit(0)
        }
        if !value.isEmpty && value != lastText {
            lastText = value
            output.send(["type": "partial", "text": value])
        }
    }

    private func fail(_ error: DictationError) -> Never {
        stopCapture()
        drive?.cancel()
        task?.cancel()
        output.send(["type": "error", "code": error.rawValue])
        _exit(0)
    }
}
