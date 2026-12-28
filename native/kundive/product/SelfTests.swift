#if KUNDIVE_SELF_TEST
import Foundation
import CoreGraphics

// Compile with -D KUNDIVE_SELF_TEST. No NSApplication, TCC, AX, event taps,
// window list, OCR or capture: only synthetic values and an in-memory bitmap.
enum SelfTests {
    static func run() {
        do { try exercise() } catch { fatalError("Unexpected synthetic test failure: \(error)") }
    }

    private static func exercise() throws {
        var passed = 0
        func check(_ value: Bool, line: Int = #line) {
            guard value else { fatalError("check failed at line \(line)") }
            passed += 1
        }
        func rejects(_ code: Failure, line: Int = #line, _ test: () throws -> Void) {
            do { try test(); fatalError("accepted at line \(line)") }
            catch { check(error as? Failure == code, line: line) }
        }
        func request(_ fields: JSON) throws -> Request {
            try Request(JSONSerialization.data(withJSONObject: fields))
        }
        let ping = try request(["id": 42, "op": "ping"])
        check(ping.id == 42 && ping.op == "ping" && ping.fields.isEmpty)
        for bad: Any in [true, 2.25, "7", NSNull(), 9007199254740992] {
            rejects(.invalid) { _ = try request(["op": "ping", "id": bad]) }
        }
        rejects(.invalid) { try request(["id": 1, "op": "ping", "data": [:]]).require() }
        check(boolean(1) == nil && boolean(false) == false && integer(true) == nil)
        let session = Session(life: Lifetime()) { _ in fatalError("unexpected event") }
        rejects(.invalid) { _ = try session.handle(request(["id": 1, "op": "frame"])) }
        rejects(.invalid) { _ = try session.handle(request(["id": 2, "op": "frame", "windowId": 0])) }
        rejects(.invalid) { _ = try session.handle(request(["id": 3, "op": "frame", "windowId": 1, "controls": false])) }
        rejects(.scope) { _ = try session.handle(request(["id": 4, "op": "frame", "windowId": 1])) }
        check(Policy.maxControls == 256)
        let owner = Instance(pid: 101, bundle: "local.test", launch: Date(timeIntervalSince1970: 400))
        check(owner != Instance(pid: 101, bundle: owner.bundle, launch: owner.launch.addingTimeInterval(1)))
        let bounds = CGRect(x: -800, y: -100, width: 800, height: 400)
        let display = Display(id: 7, frame: bounds, scale: 2)
        let location = Location(owner: owner, frame: bounds, displays: [display], title: "Draft", windowNumber: 9)
        check(location != Location(owner: owner, frame: bounds, displays: [display], title: "Draft", windowNumber: 10))
        check(location != Location(owner: owner, frame: bounds.offsetBy(dx: 1, dy: 0), displays: [display], title: "Draft", windowNumber: 9))
        check(display != Display(id: 7, frame: bounds, scale: 1))
        check(try location.rectangle([0.25, 0, 0.5, 0.25]) == CGRect(x: -600, y: -100, width: 400, height: 100))
        for rect: [Any] in [[0, 0, 0, 1], [0, 0, 1, 0], [0, 0, 1.1, 1], [0.7, 0, 0.4, 1], [0, -1, 1, 1], [true, 0, 1, 1], [Double.nan, 0, 1, 1]] {
            rejects(.scope) { _ = try location.rectangle(rect) }
        }
        rejects(.invalid) { _ = try location.rectangle([0, 1]) }
        for app in ["Terminal", "1Password", "Bitwarden", "Keychain Access", "System Settings", "iTerm2", "密码"] {
            check(Policy.excluded(app, "local.test"))
        }
        check(!Policy.excluded("Example", "local.example"))
        check(Policy.safeWindow("Draft") && !Policy.safeWindow("Private Browsing"))
        check(Policy.safeNode(role: "AXTextField", subrole: "", protected: false))
        check(!Policy.safeNode(role: "AXTextField", subrole: "AXSecureTextField", protected: false))
        check(!Policy.safeNode(role: "AXSecureGroup", subrole: "", protected: false))
        check(!Policy.safeNode(role: "AXGroup", subrole: "", protected: true))
        check(!Policy.safeNode(role: "AXSheet", subrole: "", protected: false))
        try Policy.checkFrame([("Draft editor", 0.91), ("标题", 0.95)], barcode: false)
        rejects(.unsafe) { try Policy.checkFrame([], barcode: false) }
        rejects(.unsafe) { try Policy.checkFrame([("Draft", 1)], barcode: true) }
        rejects(.unsafe) { try Policy.checkFrame([("Draft", 0.2)], barcode: false) }
        rejects(.unsafe) { try Policy.checkFrame([("API", 1), ("Key", 1)], barcode: false) }
        for line in ["••••••", "Private Window", "登录", "PIN", "654321", "Contraseña", "保管私钥", "one time code"] {
            rejects(.unsafe) { try Policy.checkFrame([(line, 1)], barcode: false) }
        }
        for word in ["AXSecureTextField", "ＰＡＳＳＷＯＲＤ", "验证码", "API_key", "4111 1111 1111 1111", "sign in", "name@example.invalid"] {
            check(Policy.sensitive(word))
        }
        for word in ["删除", "Ｐａｙ", "S-e-n-d", "授权", "rm -rf x", "$(echo x)", "line\nnext", "\u{202e}", "", String(repeating: "x ", count: 251)] {
            check(!Policy.validText(word))
        }
        func actions(_ role: String, _ label: String, _ enabled: Bool = true) -> [String] {
            Policy.actions(role: role, label: label, enabled: enabled, canFocus: true, canWrite: true, canPress: true)
        }
        let allowed = actions("AXTextField", "标题")
        check(allowed == ["focus", "setText"])
        check(Policy.containsCode("６５４３２１") && Policy.containsCode("Code 1234"))
        check(!Policy.containsCode("Item 123"))
        check(actions("AXTextField", "Description") == allowed)
        check(actions("AXTextField", "Preset") == allowed)
        check(actions("AXTextField", "Reset") == [] && actions("AXTextField", "Run Script") == [])
        check(!Policy.validText("script") && !Policy.validText("reset"))
        check(actions("AXTextField", "标题", false).isEmpty)
        check(actions("AXButton", "Delete").isEmpty && actions("AXButton", "OK").isEmpty)
        check(actions("AXCheckBox", "Show Preview") == ["press"])
        check(actions("AXLink", "Details").isEmpty)
        func control(_ label: String, _ rect: CGRect) -> ControlState {
            ControlState(role: "AXTextField", subrole: "", label: label, identifier: "internal", frame: rect, enabled: true, actions: allowed)
        }
        let original = control("标题", bounds)
        check(original != control("正文", bounds))
        check(original != control("标题", bounds.offsetBy(dx: 0, dy: 2)))
        check(Set(original.json(5).keys) == ["ref", "role", "label", "enabled", "actions"])
        check(original.json(5, toggle: true)["toggle"] == nil)
        let preview = ControlState(role: "AXCheckBox", subrole: "", label: "Show Preview", identifier: "internal",
                                   frame: bounds, enabled: true, actions: ["press"])
        check(preview.json(5, toggle: false)["toggle"] as? Bool == false)
        check(preview.json(5, toggle: true)["toggle"] as? Bool == true)
        for mode in [ObservationMode.guide, .rehearse] {
            var readOnly = Grant(mode: mode)
            try readOnly.mark(5)
            rejects(.scope) { _ = try readOnly.arm(readOnly.token) }
            rejects(.scope) { try readOnly.consume(readOnly.token, ref: 5) }
        }
        check(ObservationMode(rawValue: "unknown") == nil)
        var grant = Grant(mode: .operate)
        let token = grant.token
        try grant.mark(nil)
        rejects(.stale) { _ = try grant.arm(token) }
        try grant.mark(5)
        rejects(.stale) { _ = try grant.arm("old") }
        rejects(.expired) { _ = try grant.arm(token, now: grant.issued + .seconds(66)) }
        check(try grant.arm(token) == 5)
        rejects(.stale) { try grant.mark(4) }
        try grant.consume(token, ref: 5)
        rejects(.stale) { try grant.consume(token, ref: 5) }
        var other = Grant(mode: .operate)
        try other.mark(1)
        _ = try other.arm(other.token)
        rejects(.stale) { try other.consume(other.token, ref: 2) }
        rejects(.stale) { try other.consume(other.token, ref: 1) }
        var unarmed = Grant(mode: .operate)
        rejects(.stale) { try unarmed.consume(unarmed.token, ref: 1) }
        var expired = Grant(mode: .operate)
        try expired.mark(2)
        _ = try expired.arm(expired.token)
        rejects(.expired) { try expired.consume(expired.token, ref: 2, now: .now + .seconds(6)) }
        var fields: JSON = ["op": "execute", "id": 4, "token": token, "ref": 5, "action": "setText", "text": "周报"]
        check(try Command(request(fields), actions: allowed).text == "周报")
        fields["rect"] = [0, 0, 1, 1]
        rejects(.invalid) { _ = try Command(request(fields), actions: allowed) }
        fields.removeValue(forKey: "rect")
        fields["text"] = "sudo example"
        rejects(.unsafe) { _ = try Command(request(fields), actions: allowed) }
        fields["action"] = "click"
        rejects(.unsafe) { _ = try Command(request(fields), actions: allowed) }
        var state = InterruptState()
        let t = ContinuousClock.now
        check(state.input(isEscape: true) == nil)
        state.start()
        check(state.input(isEscape: false) == .takeover && !state.active && !state.listening)
        state.start()
        check(state.input(isEscape: true, now: t) == .takeover && !state.active && state.listening)
        check(state.input(isEscape: false, now: t + .milliseconds(20)) == nil)
        check(state.input(isEscape: true, now: t + .milliseconds(999)) == .stop && !state.listening)
        state.start()
        _ = state.input(isEscape: true, now: t)
        check(state.input(isEscape: true, now: t + .milliseconds(1001)) == nil && !state.listening)
        state.start()
        check(state.lose() == .lost && !state.active && state.lose() == nil)
        check(Lifetime.alive(parent: 10, actual: 10, elapsed: .seconds(3)))
        check(!Lifetime.alive(parent: 10, actual: 10, elapsed: .seconds(15)))
        check(!Lifetime.alive(parent: 10, actual: 1, elapsed: .zero))
        // Only an explicit start after the OS prompt may open the audio engine.
        for phase in [DictationPhase.requesting, .authorized, .recording, .finishing] {
            check(phase.receiving("start") == (phase == .authorized ? .recording : nil))
            check(phase.receiving("finish") == (phase == .recording ? .finishing : nil))
            check(phase.receiving("cancel") == nil && phase.receiving("execute") == nil)
        }
        check(Dictation.identifier("zh") == "zh-CN" && Dictation.identifier("en_GB") == "en-GB")
        check(try Dictation.normalized("   打开设置  ") == "打开设置")
        let limit = String(repeating: "💬", count: 2000)
        check(try Dictation.normalized(limit) == limit)
        check((try? Dictation.normalized(limit + "a")) == nil)
        check(DictationError.recognition(NSError(domain: "kAFAssistantErrorDomain", code: 1110)) == .empty)
        check(DictationError.recognition(NSError(domain: "different", code: 1110)) == .failed)
        // Integer frames exercise capture independent of AVAudioEngine or
        // Speech permissions. A short impulse must not issue a barge-in.
        var drive = DriveSegments<Int>()
        for i in 0..<30 {
            let level: Float = (i == 3 || i == 4) ? 0.2 : 0.001
            guard try drive.capture(i, rms: level, seconds: 0.02) == nil else { fatalError("false onset") }
        }
        check(!drive.active && drive.drain() == nil)
        check(try drive.capture(30, rms: 0.12, seconds: 0.02) == nil)
        check(try drive.capture(31, rms: 0.12, seconds: 0.02) == nil)
        check(try drive.capture(32, rms: 0.12, seconds: 0.02) == 1)
        let first = drive.drain()!
        check(first.id == 1 && !first.ended && drive.active && drive.recognizing == 1)
        check(first.audio == Array(18...32))
        check(drive.drain() == nil)
        for i in 33...64 { _ = try drive.capture(i, rms: 0, seconds: 0.02) }
        check(drive.active && drive.drain()?.ended == false) // 640 ms gap
        _ = try drive.capture(65, rms: 0, seconds: 0.02)
        check(!drive.active && drive.drain()?.ended == true)
        // Capture the next two phrases during an outstanding finalization.
        // Only the onset notices are immediate. Samples stay in order.
        var starts = [Int]()
        for i in 66...137 {
            let level: Float = (i < 69 || (102...104).contains(i)) ? 0.2 : 0
            if let start = try drive.capture(i, rms: level, seconds: 0.02) { starts.append(start) }
        }
        check(starts == [2, 3])
        check(try drive.drain() == nil && drive.complete(2, text: "wrong order") == nil)
        check(try drive.complete(1, text: "first") == "first" && drive.complete(1, text: "late") == nil)
        let second = drive.drain()!
        check(second.id == 2 && second.ended && second.audio == Array(66...101))
        check(try drive.complete(2, text: "") == "" && drive.complete(2, text: "late") == nil)
        let third = drive.drain()!
        check(third.id == 3 && third.ended && third.audio == Array(102...137))
        check(try drive.complete(3, text: "third") == "third" && drive.recognizing == nil)
        // Only a local pause can turn an early OS final into an instruction.
        for i in 0..<3 { _ = try drive.capture(i, rms: 0.1, seconds: 0.02) }
        do {
            _ = try drive.complete(4, text: "truncated")
            fatalError("accepted a final during speech")
        } catch { check(error as? DictationError == .failed) }
        for i in 3..<11 { _ = try drive.capture(i, rms: 0, seconds: 0.02) }
        check(try drive.complete(4, text: "deferred") == nil && drive.earlyFinal == "deferred")
        var interrupted = drive
        do {
            _ = try interrupted.capture(11, rms: 0.1, seconds: 0.02)
            fatalError("accepted speech lost after an early final")
        } catch { check(error as? DictationError == .failed) }
        for i in 11..<36 { _ = try drive.capture(i, rms: 0, seconds: 0.02) }
        check(try drive.complete(4, text: "later") == "deferred" && drive.earlyFinal == nil && !drive.active)
        for i in 36..<39 { _ = try drive.capture(i, rms: 0.1, seconds: 0.02) }
        check(drive.recognizing == 5 && drive.drain()?.audio == [36, 37, 38])
        do {
            for i in 0..<2300 { _ = try drive.capture(i, rms: 0.1, seconds: 0.02) }
            fatalError("accepted unbroken speech past the duration limit")
        } catch { check(error as? DictationError == .tooLong) }
        do {
            _ = try drive.capture(0, rms: .nan, seconds: 0.02)
            fatalError("accepted invalid audio")
        } catch { check(error as? DictationError == .unavailable) }
        check(Capture.size(CGSize(width: 3200, height: 1800)) == (1600, 900))
        guard let context = CGContext(data: nil, width: 40, height: 24, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
            let bitmap = context.makeImage(), let jpeg = try Data(base64Encoded: Capture.jpeg(bitmap)) else { throw Failure.invalid }
        check(jpeg.starts(with: [255, 216]) && jpeg.suffix(2) == Data([255, 217]) && jpeg.count <= 1_048_576)
        print("PASS: \(passed) synthetic checks")
    }
}
#endif
