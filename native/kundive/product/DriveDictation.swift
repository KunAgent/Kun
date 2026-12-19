import Accelerate
import AVFoundation
import Foundation
import Speech

// Capture never waits for a Speech result. New speech can therefore suspend
// desktop work even while the preceding phrase is still being finalized.
// The Apple requests themselves are serial, with bounded in-memory audio.
struct DriveSegments<Frame> {
    private struct Phrase {
        let id: Int
        var audio: [Frame]
        var ended = false
    }

    private var phrases = [Phrase]()
    private var preroll = [(frame: Frame, duration: Double)]()
    private var buffered = 0.0
    private var onset = 0.0
    private var silence = 0.0
    private var duration = 0.0
    private var noise: Float = 0.001
    private var counter = 0
    private(set) var earlyFinal: String?
    var active: Bool { phrases.last?.ended == false }
    var recognizing: Int? { phrases.first?.id }

    // Use sample durations rather than tap counts. Core Audio may choose a
    // different buffer size after opening the device.
    mutating func capture(_ frame: Frame, rms: Float, seconds: Double) throws -> Int? {
        guard rms.isFinite, seconds > 0, seconds.isFinite else { throw DictationError.unavailable }
        if !active {
            preroll.append((frame, seconds))
            buffered += seconds
            while let first = preroll.first, buffered - first.duration >= 0.3 {
                buffered -= first.duration
                preroll.removeFirst()
            }
            // Keep the start threshold higher than the end threshold. A
            // transient click shouldn't interrupt the running task.
            if rms < max(0.005, 2.8 * noise) {
                noise += 0.05 * (rms - noise)
                onset = 0
                return nil
            }
            onset += seconds
            guard onset >= 0.06 else { return nil }
            guard phrases.count < 8 else { throw DictationError.unavailable }
            counter += 1
            phrases.append(Phrase(id: counter, audio: preroll.map(\.frame)))
            preroll.removeAll(keepingCapacity: true)
            duration = onset
            buffered = 0
            onset = 0
            silence = 0
            return counter
        }
        duration += seconds
        // Never promote a duration-truncated command to a completed phrase.
        guard duration < 45 else { throw DictationError.tooLong }
        silence = rms < max(0.003, 1.6 * noise) ? silence + seconds : 0
        // Speech has already closed this request. More words now would be
        // missing from the transcript, so a pending result cannot be used.
        if earlyFinal != nil && silence == 0 { throw DictationError.failed }
        let last = phrases.count - 1
        phrases[last].audio.append(frame)
        if silence >= 0.65 { phrases[last].ended = true }
        return nil
    }

    mutating func drain() -> (id: Int, audio: [Frame], ended: Bool)? {
        guard let first = phrases.first, !first.audio.isEmpty else { return nil }
        phrases[0].audio = []
        return (first.id, first.audio, first.ended)
    }

    mutating func complete(_ id: Int, text: String) throws -> String? {
        guard let first = phrases.first, first.id == id else { return nil }
        if !first.ended {
            // An OS final alone is not an utterance boundary. Allow a
            // result during silence to wait for the local endpoint.
            guard silence >= 0.12 else { throw DictationError.failed }
            if earlyFinal == nil { earlyFinal = text }
            return nil
        }
        let committed = earlyFinal ?? text
        earlyFinal = nil
        phrases.removeFirst()
        return committed
    }
}

final class DriveDictation {
    private let recognizer: SFSpeechRecognizer
    private let output: Output
    private let fail: (DictationError) -> Never
    private var segments = DriveSegments<AVAudioPCMBuffer>()
    private var task: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var partial = ""
    private var lastAudio = ContinuousClock.now
    private var lastSpeech = ContinuousClock.now
    private var lastMeter = ContinuousClock.now

    init(recognizer: SFSpeechRecognizer, output: Output, fail: @escaping (DictationError) -> Never) {
        self.recognizer = recognizer
        self.output = output
        self.fail = fail
    }

    func install(input: AVAudioInputNode, format: AVAudioFormat) {
        let rate = format.sampleRate
        guard format.commonFormat == .pcmFormatFloat32, (8_000...384_000).contains(rate),
              let mono = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1) else { fail(.unavailable) }
        let capacity = DispatchSemaphore(value: 8)
        input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(rate / 10), format: format) { buffer, _ in
            // Copy before returning the tap buffer. Never block the audio
            // thread on IPC or let a stalled main queue retain unbounded PCM.
            guard buffer.frameLength > 0 else { return }
            guard capacity.wait(timeout: .now()) == .success, let channel = buffer.floatChannelData?[0] else { _exit(1) }
            let count = Int(buffer.frameLength)
            let samples: [Float]
            if buffer.stride == 1 {
                samples = Array(UnsafeBufferPointer(start: channel, count: count))
            } else {
                samples = (0..<count).map { channel[$0 * buffer.stride] }
            }
            DispatchQueue.main.async { [samples] in
                defer { capacity.signal() }
                self.receive(samples, format: mono)
            }
        }
        checkInput()
    }

    private func checkInput() {
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { fail(.microphone) }
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else { fail(.permission) }
        guard ContinuousClock.now - lastAudio < .seconds(5) else { fail(.unavailable) }
        guard ContinuousClock.now - lastSpeech < .seconds(90) else { fail(.timeout) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.checkInput() }
    }

    private func receive(_ samples: [Float], format: AVAudioFormat) {
        lastAudio = .now
        let window = Int(format.sampleRate / 50) // 20 ms
        var peak: Float = 0
        for from in stride(from: 0, to: samples.count, by: window) {
            let count = min(window, samples.count - from)
            guard let frame = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
                  let channel = frame.floatChannelData?[0] else { fail(.unavailable) }
            frame.frameLength = AVAudioFrameCount(count)
            samples.withUnsafeBufferPointer { channel.update(from: $0.baseAddress! + from, count: count) }
            var rms: Float = 0
            vDSP_rmsqv(channel, 1, &rms, vDSP_Length(count))
            peak = max(rms, peak)
            do {
                if let id = try segments.capture(frame, rms: rms, seconds: Double(count) / format.sampleRate) {
                    output.send(["type": "speaking", "segment": id])
                }
            } catch { fail((error as? DictationError) ?? .failed) }
            if segments.active { lastSpeech = .now }
            pump()
        }
        if ContinuousClock.now - lastMeter >= .milliseconds(100) {
            lastMeter = .now
            output.send(["type": "level", "level": min(1, peak * 8)])
        }
    }

    private func pump() {
        guard let chunk = segments.drain() else { return }
        let id = chunk.id
        if let text = segments.earlyFinal {
            if chunk.ended { complete(id, text: text) }
            return
        }
        if request == nil {
            guard recognizer.isAvailable else { fail(.unavailable) }
            let next = SFSpeechAudioBufferRecognitionRequest()
            next.shouldReportPartialResults = true
            next.taskHint = .dictation
            next.addsPunctuation = true
            next.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
            request = next
            task = recognizer.recognitionTask(with: next) { result, error in
                guard self.segments.recognizing == id, self.segments.earlyFinal == nil else { return }
                if let error {
                    let code = DictationError.recognition(error as NSError)
                    if code == .empty { return self.complete(id, text: "") }
                    self.fail(code)
                }
                guard let result else { self.fail(.failed) }
                guard let text = try? Dictation.normalized(result.bestTranscription.formattedString) else { self.fail(.tooLong) }
                if result.isFinal { return self.complete(id, text: text) }
                if !text.isEmpty && self.partial != text {
                    self.partial = text
                    self.output.send(["type": "partial", "segment": id, "text": text])
                }
            }
        }
        guard let request else { fail(.failed) }
        for frame in chunk.audio { request.append(frame) }
        if chunk.ended {
            request.endAudio()
            task?.finish()
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
                if self.segments.recognizing == id { self.fail(.unavailable) }
            }
        }
    }

    private func complete(_ id: Int, text: String) {
        let committed: String
        do {
            guard let result = try segments.complete(id, text: text) else { return }
            committed = result
        } catch { fail(.failed) }
        request = nil
        task = nil
        partial = ""
        output.send(["type": "segment", "segment": id, "text": committed])
        pump()
    }

    func cancel() {
        task?.cancel()
    }
}
