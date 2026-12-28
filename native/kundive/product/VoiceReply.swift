import AVFoundation
import Foundation

// A separate, single-use speaker. It has no capture engine, window access or
// command parser. Keep stdin open until playback finishes; EOF cancels it.
final class VoiceReply: NSObject, AVSpeechSynthesizerDelegate {
    static func run(_ language: String) -> Never {
        let parent = getppid()
        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
        timer.schedule(deadline: .now(), repeating: .milliseconds(100))
        timer.setEventHandler {
            if parent <= 1 || getppid() != parent || Lifetime.detached() { _exit(1) }
        }
        timer.resume()
        DispatchQueue.global().asyncAfter(deadline: .now() + 65) { _exit(1) }
        var data = Data()
        var byte: UInt8 = 0
        while true {
            let count = Darwin.read(STDIN_FILENO, &byte, 1)
            if count < 0 && errno == EINTR { continue }
            guard count == 1 else { _exit(1) }
            if byte == 10 { break }
            guard data.count < 6144 else { _exit(1) }
            data.append(byte)
        }
        guard let text = String(data: data, encoding: .utf8), !text.isEmpty, text.utf16.count <= 1500,
              text.rangeOfCharacter(from: .controlCharacters) == nil else { _exit(1) }
        let speaker = VoiceReply()
        let locale = Dictation.identifier(language)
        let voices = AVSpeechSynthesisVoice.speechVoices().filter {
            $0.identifier.hasPrefix("com.apple.voice.") && $0.language.hasPrefix(language + "-")
        }
        guard let voice = voices.first(where: { $0.language == locale }) ?? voices.first,
              !Lifetime.detached(), getppid() == parent else { _exit(1) }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        #if KUNDIVE_SELF_TEST
        utterance.volume = 0
        #endif
        let synth = AVSpeechSynthesizer()
        synth.delegate = speaker
        synth.speak(utterance)
        withExtendedLifetime((timer, speaker, synth)) { CFRunLoopRun() }
        _exit(1)
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { _exit(0) }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { _exit(1) }
}
