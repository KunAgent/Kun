using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace KunDive
{
    internal static class DesktopPolicy
    {
        internal const int Limit = 256;

        static readonly string[] SensitiveTerms = {
            "password", "passkey", "passcode", "securetext", "securefield", "secret", "token", "apikey", "privatekey",
            "accesskey", "recoveryphrase", "seedphrase", "credential", "authenticator", "login", "signin",
            "verificationcode", "onetimecode", "otp", "2fa", "creditcard", "cardnumber", "cvv", "banking",
            "securitycode", "accountnumber", "pinentry", "authorization", "passphrase", "recoverykey", "payment",
            "checkout", "secureinput", "secureentry", "protectedcontent", "recoverycode", "oneusecode", "onetimepin",
            "twofactor", "multifactor", "wallet", "securitykey", "keychain", "oauth", "支付", "付款", "密码", "密碼",
            "口令", "密钥", "密鑰", "私钥", "私鑰", "验证码", "驗證碼", "登录", "登入", "助记词", "助記詞", "信用卡",
            "银行卡", "动态码", "登录码", "动态口令", "授权", "授權", "钱包", "錢包", "パスワード", "ログイン",
            "비밀번호", "로그인", "motdepasse", "contrasena", "senha", "passwort", "пароль"
        };
        static readonly string[] UnsafeTitles = {
            "incognito", "inprivate", "privatebrowsing", "privatewindow", "authenticat", "verifyidentity",
            "privacysecurity", "securityprivacy", "windowssecurity", "useraccountcontrol", "unlock", "bankaccount",
            "transferfunds", "无痕", "無痕", "隐私浏览", "私密浏览", "身份验证", "解锁", "转账", "轉帳", "用户帐户控制"
        };
        static readonly string[] UnsafeActions = {
            "send", "delete", "trash", "erase", "remove", "purchase", "buy", "pay", "transfer", "submit", "confirm",
            "allow", "permission", "authorize", "grant", "terminal", "shell", "sudo", "publish", "save", "install",
            "upload", "share", "command", "execute", "reset", "disable", "enable", "accept", "agree", "unlock",
            "console", "script", "bash", "ssh", "chmod", "curl", "wget", "cmdexe", "命令", "控制台", "脚本", "腳本",
            "发送", "發送", "删除", "刪除", "移除", "清空", "购买", "購買", "转账", "轉帳", "提交", "确认", "確認",
            "同意", "允许", "允許", "权限", "權限", "终端", "終端", "执行", "執行", "发布", "發佈", "保存", "储存", "安装", "分享"
        };
        static readonly string[] Excluded = {
            "terminal", "powershell", "conhost", "cmd", "pwsh", "mintty", "alacritty", "putty", "termius", "tabby",
            "securecrt", "systemsettings", "logonui", "winlogon", "consent", "lockapp", "taskmgr", "securityhealth",
            "securitycenter", "bitwarden", "1password", "keepass", "dashlane", "lastpass", "protonpass", "regedit",
            "系统设置", "系統設定", "终端", "終端"
        };
        static readonly HashSet<string> SafeToggles = new HashSet<string> {
            "details", "showdetails", "preview", "showpreview", "wordwrap", "wraptext", "bold", "italic", "underline",
            "grid", "showgrid", "sidebar", "showsidebar", "详情", "显示详情", "预览", "自动换行", "粗体", "斜体", "下划线", "侧边栏"
        };
        static readonly Regex SensitivePattern = new Regex(
            @"(?i)\b(?:pin|pwd|cvc|iban|ssn|mfa|totp)\b|(?:[●•∙◉✱＊*]\s*){3,}|\b(?:sk[-_]|gh[pousr]_|AKIA|eyJ)[\w.-]{8,}|(?:\d[ -]?){13,}|\S+@\S+\.\S+|[A-Za-z0-9_+/=-]{32,}",
            RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(50));

        static string Key(string value)
        {
            var text = value.Normalize(NormalizationForm.FormKD).ToLowerInvariant();
            return new string(text.Where(char.IsLetterOrDigit).ToArray());
        }

        // Regex character classes on .NET Framework inspect UTF-16 units. Check
        // scalar categories too (e.g. supplementary tag controls), before Normalize.
        static bool UnsafeUnicode(string text)
        {
            for (int i = 0; i < text.Length; i++) {
                if (char.IsSurrogate(text[i]) && !char.IsSurrogatePair(text, i)) return true;
                switch (CharUnicodeInfo.GetUnicodeCategory(text, i)) {
                    case UnicodeCategory.Control:
                    case UnicodeCategory.Format:
                    case UnicodeCategory.LineSeparator:
                    case UnicodeCategory.ParagraphSeparator: return true;
                }
                if (char.IsHighSurrogate(text[i])) i++;
            }
            return false;
        }

        public static bool Sensitive(string text) =>
            text == null || text.Length > 1024 || UnsafeUnicode(text) ||
            SensitiveTerms.Any(Key(text).Contains) || SensitivePattern.IsMatch(text);

        public static bool SafeTitle(string title) => !Sensitive(title) && !UnsafeTitles.Any(Key(title).Contains);
        internal static bool UnsafeApp(string app) => Sensitive(app) || Excluded.Any(Key(app).Contains);
        internal static bool Dangerous(string text) => Sensitive(text) || UnsafeActions.Any(Key(text).Contains);
        internal static bool SafeToggle(string label) => !Dangerous(label) && SafeToggles.Contains(Key(label));
        internal static bool ValidText(string text) =>
            !string.IsNullOrWhiteSpace(text) && text.Length <= 500 && text.IndexOf('\uFFFD') < 0 && !Dangerous(text) &&
            !Regex.IsMatch(text.Trim(), @"(?i)^(?:[=+@/\\-]|rm\s|sh\s|python\d*\s|open\s|cmd\b|pwsh\b|start\s)|[;|`<>]|\$\(");

        // Policy folding is never applied to approved text or to verification.
        internal static bool ExactText(string approved, string actual) =>
            approved != null && string.Equals(approved, actual, StringComparison.Ordinal);

        internal static Rectangle RelativeBounds(Rectangle window, object data)
        {
            if (!(data is IList values) || values.Count != 4) throw new Failure("invalid");
            var n = new double[4];
            for (int i = 0; i < 4; i++) {
                object v = values[i];
                if (!(v is int || v is long || v is double || v is decimal)) throw new Failure("invalid");
                n[i] = Convert.ToDouble(v, CultureInfo.InvariantCulture);
                if (!(n[i] >= 0 && n[i] <= 1)) throw new Failure("scope");
            }
            if (n[2] <= 0 || n[3] <= 0 || n[0] + n[2] > 1 || n[1] + n[3] > 1) throw new Failure("scope");
            return Rectangle.FromLTRB(
                window.Left + (int)(n[0] * window.Width), window.Top + (int)(n[1] * window.Height),
                window.Left + (int)Math.Ceiling((n[0] + n[2]) * window.Width),
                window.Top + (int)Math.Ceiling((n[1] + n[3]) * window.Height));
        }
    }
}
