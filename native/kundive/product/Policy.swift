import Foundation

typealias JSON = [String: Any]

enum Failure: String, Error {
    case invalid, unavailable, permissions, scope, unsafe, stale, changed, expired, timeout, limit, unverified
}

func number(_ value: Any?) -> NSNumber? {
    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else { return nil }
    return n
}

func integer(_ value: Any?) -> Int? {
    guard let n = number(value), abs(n.doubleValue) <= 9_007_199_254_740_991 else { return nil }
    return Int(exactly: n.doubleValue)
}

func boolean(_ value: Any?) -> Bool? {
    guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
    return n.boolValue
}

struct Request {
    let id: Int
    let op: String
    let fields: JSON

    init(_ data: Data) throws {
        guard data.count <= 16384, let object = try? JSONSerialization.jsonObject(with: data) as? JSON,
              let id = integer(object["id"]), let op = object["op"] as? String else { throw Failure.invalid }
        self.id = id
        self.op = op
        fields = object.filter { $0.key != "op" && $0.key != "id" }
    }

    func require(_ keys: String...) throws {
        guard Set(fields.keys) == Set(keys) else { throw Failure.invalid }
    }

    func positive(_ key: String) throws -> Int {
        guard let n = integer(fields[key]), n > 0 else { throw Failure.invalid }
        return n
    }
}

struct Instance: Equatable {
    let pid: Int32
    let bundle: String
    let launch: Date
}

struct Display: Equatable {
    let id: UInt32
    let frame: CGRect
    let scale: CGFloat
}

struct Location: Equatable {
    let owner: Instance
    let frame: CGRect
    let displays: [Display]
    let title: String
    let windowNumber: UInt32?

    func rectangle(_ raw: Any?) throws -> CGRect {
        guard let values = raw as? [Any], values.count == 4 else { throw Failure.invalid }
        let n = values.compactMap { number($0)?.doubleValue }
        guard n.count == 4, n.allSatisfy({ (0...1).contains($0) }), n[2] > 0, n[3] > 0,
              n[0] + n[2] <= 1, n[1] + n[3] <= 1 else { throw Failure.scope }
        return CGRect(x: frame.minX + n[0] * frame.width, y: frame.minY + n[1] * frame.height,
                      width: n[2] * frame.width, height: n[3] * frame.height)
    }
}

enum Policy {
    static let maxControls = 256
    static let maxImageBytes = 1024 * 1024
    static let roles: Set<String> = ["AXTextField", "AXTextArea", "AXButton", "AXCheckBox", "AXRadioButton",
        "AXPopUpButton", "AXComboBox", "AXDisclosureTriangle", "AXLink", "AXTab", "AXSlider", "AXSwitch", "AXStaticText"]

    private static func normalized(_ s: String) -> String {
        s.precomposedStringWithCompatibilityMapping.folding(options: [.diacriticInsensitive, .caseInsensitive],
            locale: Locale(identifier: "en_US_POSIX")).filter { $0.isLetter || $0.isNumber }
    }

    private static let sensitiveTerms = ["password", "passkey", "passcode", "securetext", "securefield", "secret", "token",
        "apikey", "privatekey", "accesskey", "recoveryphrase", "seedphrase", "keychain", "credential", "authenticator",
        "login", "signin", "verificationcode", "onetimecode", "otp", "2fa", "creditcard", "cardnumber", "cvv", "banking",
        "securitycode", "accountnumber", "pinentry", "authorizationcode", "passphrase", "recoverykey", "accesstoken", "payment", "checkout", "支付", "付款",
        "密码", "密碼", "口令", "密钥", "密鑰", "私钥", "私鑰", "验证碼", "验证码", "驗證碼", "登录", "登入", "助记词", "信用卡", "银行卡",
        "secureinput", "secureentry", "protectedcontent", "recoverycode", "oneusecode", "onetimepin", "twofactor", "multifactor", "wallet",
        "securitykey", "keychain", "oauth", "authorization", "密码箱", "登录码", "动态码", "动态口令", "助記詞", "授權", "授权", "钱包", "錢包",
        "パスワード", "ログイン", "비밀번호", "로그인", "motdepasse", "contrasena", "passwort", "senha", "пароль"]
    private static let dangerousTerms = ["send", "delete", "trash", "erase", "remove", "purchase", "buy", "pay", "checkout",
        "transfer", "submit", "confirm", "allow", "permission", "authorize", "grant", "terminal", "shell", "sudo", "publish",
        "save", "install", "upload", "share", "command", "execute", "reset", "disable", "enable", "accept", "agree", "unlock",
        "console", "script", "powershell", "bash", "zsh", "ssh", "chmod", "curl", "wget", "命令", "控制台", "脚本", "腳本",
        "发送", "發送", "删除", "刪除", "移除", "清空", "付款", "购买", "購買", "转账", "轉帳", "支付", "提交", "确认", "確認",
        "同意", "允许", "允許", "权限", "權限", "授权", "授權", "终端", "終端", "执行", "執行", "发布", "發佈", "保存", "储存", "安装", "分享"]

    static func sensitive(_ s: String) -> Bool {
        guard s.utf8.count <= 1024 else { return true }
        let key = normalized(s)
        return sensitiveTerms.contains(where: key.contains) ||
            s.range(of: #"(?i)\b(?:pin|pwd|cvc|iban|ssn|mfa|totp)\b|(?:[●•∙◉✱＊*]\s*){3,}"#, options: .regularExpression) != nil ||
            s.range(of: #"(?i)\b(?:sk[-_]|gh[pousr]_|AKIA|eyJ)[\w.-]{8,}|(?:\d[ -]?){13,}|\S+@\S+\.\S+|[A-Za-z0-9_+/=-]{32,}"#, options: .regularExpression) != nil
    }

    static func safeWindow(_ title: String) -> Bool {
        let key = normalized(title)
        return clean(title) && !sensitive(title) && !["incognito", "privatebrowsing", "privatewindow", "authenticat", "verifyidentity",
            "privacysecurity", "securityprivacy", "unlock", "bankaccount", "transferfunds", "无痕", "無痕", "隐私浏览", "私密浏览", "身份验证", "解锁", "转账", "轉帳"].contains(where: key.contains)
    }

    static func safeNode(role: String, subrole: String, protected: Bool) -> Bool {
        !protected && !role.isEmpty && !sensitive(role) && !sensitive(subrole) &&
            ![role, subrole].contains { $0.lowercased().contains("secure") || ["AXSheet", "AXDialog", "AXSystemDialog"].contains($0) }
    }

    // Check the actual frame, not a prior window title or a different instant.
    // No text/uncertain recognition is not affirmative evidence of safety.
    static func checkFrame(_ lines: [(String, Float)], barcode: Bool) throws {
        guard !barcode, !lines.isEmpty, lines.count <= 512 else { throw Failure.unsafe }
        var previous = ""
        for (line, confidence) in lines {
            guard confidence >= 0.5, !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  safeWindow(line), !sensitive(previous + " " + line),
                  !containsCode(line) else { throw Failure.unsafe }
            previous = line
        }
    }

    static func containsCode(_ label: String) -> Bool {
        label.precomposedStringWithCompatibilityMapping.range(
            of: #"(?<!\d)\d{4,8}(?!\d)"#, options: .regularExpression) != nil
    }

    static func dangerousMetadata(_ label: String) -> Bool {
        // Exact UI names only. Do not relax checks for user-supplied text.
        let name = label.trimmingCharacters(in: .whitespaces).lowercased()
        return name != "description" && name != "preset" && dangerous(label)
    }

    static func dangerous(_ s: String) -> Bool {
        let key = normalized(s)
        return sensitive(s) || dangerousTerms.contains(where: key.contains)
    }

    static func excluded(_ app: String, _ bundle: String) -> Bool {
        let name = normalized(app + " " + bundle)
        return sensitive(app) || sensitive(bundle) || ["terminal", "iterm", "warpterminal", "warpwarp", "warpdotdev", "ghostty", "alacritty", "wezterm", "termius", "tabby", "powershell", "shellfish", "securecrt",
            "kitty", "hyperterm", "systemsettings", "systempreferences", "securityagent", "authorizationhost", "loginwindow", "screensaver",
            "bitwarden", "agilebits", "keepass", "dashlane", "lastpass", "wallet", "keychain", "protonpass", "系统设置", "系統設定", "终端", "終端"].contains(where: name.contains)
    }

    static func clean(_ s: String) -> Bool {
        !s.unicodeScalars.contains { [.control, .format, .lineSeparator, .paragraphSeparator].contains($0.properties.generalCategory) }
    }

    static func validText(_ s: String) -> Bool {
        let literal = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return !literal.isEmpty && s.utf16.count <= 500 && clean(s) && !dangerous(s) &&
            literal.range(of: #"(?i)^(?:[=+@/]|rm\s|sh\s|python\d*\s|osascript\s|open\s)|[;|`]|\$\("#, options: .regularExpression) == nil
    }

    // Generic buttons, links and submit controls are guidance-only. A press needs a
    // low-risk label and a state we can actually read back (not just AX success).
    static func actions(role: String, label: String, enabled: Bool, canFocus: Bool, canWrite: Bool, canPress: Bool) -> [String] {
        guard enabled, !label.isEmpty, clean(label), !dangerousMetadata(label) else { return [] }
        if ["AXTextField", "AXTextArea"].contains(role) {
            return (canFocus ? ["focus"] : []) + (canWrite ? ["setText"] : [])
        }
        let safeToggle = ["details", "showdetails", "preview", "showpreview", "wordwrap", "wraptext", "bold", "italic", "underline",
                          "grid", "showgrid", "sidebar", "showsidebar", "详情", "显示详情", "预览", "自动换行", "粗体", "斜体", "下划线", "侧边栏"]
        return canPress && ["AXCheckBox", "AXDisclosureTriangle", "AXSwitch", "AXButton"].contains(role) &&
            safeToggle.contains(normalized(label)) ? ["press"] : []
    }
}

struct Command {
    let action: String
    let text: String?

    init(_ request: Request, actions: [String]) throws {
        guard let name = request.fields["action"] as? String, actions.contains(name) else { throw Failure.unsafe }
        action = name
        if name == "setText" {
            try request.require("token", "ref", "action", "text")
            guard let s = request.fields["text"] as? String, Policy.validText(s) else { throw Failure.unsafe }
            text = s
        } else {
            try request.require("token", "ref", "action")
            guard name == "press" || name == "focus" else { throw Failure.unsafe }
            text = nil
        }
    }
}

// Mode is fixed before observing. Marking a control in a rehearsal is not
// permission to arm it, even if a later message carries its valid token.
enum ObservationMode: String {
    case guide, rehearse, operate
}

// An observation is owned by one serial command loop. Only a marked AX ref can
// cross the approval boundary. Even a failed execute consumes the capability.
struct Grant {
    private let mode: ObservationMode
    init(mode: ObservationMode) { self.mode = mode }
    let token = UUID().uuidString
    let issued = ContinuousClock.now
    private(set) var ref: Int?
    private var armedAt: ContinuousClock.Instant?
    private var spent = false

    mutating func mark(_ target: Int?) throws {
        guard armedAt == nil, !spent else { throw Failure.stale }
        ref = target
    }

    mutating func arm(_ supplied: String?, now: ContinuousClock.Instant = .now) throws -> Int {
        guard mode == .operate else { throw Failure.scope }
        guard token == supplied, let ref, armedAt == nil, !spent else { throw Failure.stale }
        guard now - issued < .seconds(65) else { throw Failure.expired }
        armedAt = now
        return ref
    }

    mutating func consume(_ supplied: String?, ref: Int, now: ContinuousClock.Instant = .now) throws {
        guard mode == .operate else { throw Failure.scope }
        defer { spent = true }
        guard !spent, let start = armedAt, token == supplied, ref == self.ref else { throw Failure.stale }
        guard now - start < .seconds(5), now - issued < .seconds(65) else { throw Failure.expired }
    }
}
