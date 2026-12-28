using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

namespace KunDive
{
    internal sealed partial class DesktopSession : IDisposable
    {
        readonly int parentPid;
        readonly Dictionary<int, DesktopWindow> choices = new Dictionary<int, DesktopWindow>();
        int lastWindowId;
        AutomationElement boundRoot;
        DesktopOutline outline;
        Observation current;
        Takeover monitor;

        public DesktopSession(int parentPid) { this.parentPid = parentPid; }

        sealed class Observation
        {
            internal readonly DesktopWindow Target;
            internal readonly bool Operable, HasImage;
            internal readonly List<DesktopControl> Controls;
            internal readonly string Token = Guid.NewGuid().ToString("N");
            internal readonly Stopwatch Age = Stopwatch.StartNew();
            internal int Marked;
#if KUNDIVE_M3_ACCEPTED
            internal bool Armed;
#endif

            internal Observation(DesktopWindow target, List<DesktopControl> controls, bool image, bool operable)
            {
                Target = target;
                Controls = controls;
                HasImage = image;
                Operable = operable;
            }

            internal void CheckToken(string token)
            {
                if (Token != token) throw new Failure("stale");
                if (Age.ElapsedMilliseconds >= 65000) throw new Failure("expired");
            }

            internal DesktopControl Entry(int reference)
            {
                if (reference < 1 || reference > Controls.Count) throw new Failure("scope");
                return Controls[reference - 1];
            }
        }

        static void Require(Dictionary<string, object> args, params string[] keys)
        {
            if (args.Count != keys.Length || !keys.All(args.ContainsKey)) throw new Failure("invalid");
        }

        static int Positive(object value)
        {
            if (value is int number && number > 0) return number;
            if (value is long wide && wide > 0 && wide <= int.MaxValue) return (int)wide;
            throw new Failure("invalid");
        }

        // Only a negative readback may settle asynchronously. Exceptions,
        // including cancellation and identity failures, terminate immediately.
        static bool VerifyEffect(string action, Func<bool> readback)
        {
            var elapsed = Stopwatch.StartNew();
            for (int attempt = 0; attempt < 3; attempt++) {
                if (readback()) return true;
                if ((action != "focus" && action != "setText") || attempt == 2 || elapsed.ElapsedMilliseconds >= 250)
                    break;
                System.Threading.Thread.Sleep(40);
            }
            return false;
        }

        static object Permissions()
        {
            bool available = Takeover.Interactive();
            return new { accessibility = available, screen = available && WindowCapture.Available,
                         input = available && Takeover.Available };
        }

        public object Handle(string op, Dictionary<string, object> args)
        {
            // Keep Live outside the reset-on-error path: even a rejected frame
            // must leave Drive's observation, mark and monitor untouched.
            if (op == "frame") {
                if (monitor != null) throw new Failure("stale");
                Require(args, "windowId");
                var window = SelectWindow(Positive(args["windowId"]));
                var image = WindowCapture.Jpeg(window.Handle, window.Bounds);
                window.Verify();
                return new { image };
            }
            try {
                if (monitor != null && op != "execute" && op != "openBrowser" && op != "clear" && op != "disarm") throw new Failure("stale");
                switch (op) {
                    case "permissions":
                        Require(args);
                        return Permissions();
                    case "request":
                        Require(args, "kind");
                        var kind = args["kind"] as string;
                        if (kind != "screen" && kind != "accessibility" && kind != "input") throw new Failure("invalid");
                        if (kind == "input" && !Takeover.Available) throw new Failure("scope");
                        return Permissions();
                    case "windows":
                        Require(args);
                        if (!Takeover.Interactive()) throw new Failure("permissions");
                        return Enumerate(() => DesktopWindow.List(parentPid));
                    case "observe": Reset(); return Observe(args);
                    case "mark": Mark(args); return null;
                    case "clear":
                    case "disarm": Require(args); Reset(); return null;
#if KUNDIVE_M3_ACCEPTED
                    case "browser":
                        Require(args);
                        Reset();
                        ForgetWindows();
                        if (!Takeover.Available) throw new Failure("permissions");
                        browser = new BrowserGrant();
                        return new { token = browser.Token, label = Path.GetFileNameWithoutExtension(browser.Executable) };
                    case "openBrowser": return OpenBrowser(args);
                    case "arm": Arm(args); return null;
                    case "execute": return Execute(args);
#else
                    case "browser":
                    case "openBrowser":
                    case "arm":
                    case "execute": throw new Failure("scope");
#endif
                    default: throw new Failure("invalid");
                }
            } catch (Failure error) when (op == "arm" && error.Message == "stale" && monitor?.TakenOver == true) {
                // The parent pauses on takeover during arm and disarms after
                // the double-Escape interval. Leave only the passive listener
                // and window selection; resume still requires a fresh observe.
                current = null;
                throw;
            } catch {
                ForgetWindows();
                Reset();
                throw;
            }
        }

        void ForgetWindows()
        {
            choices.Clear();
            boundRoot = null;
        }

        object[] Enumerate(Func<List<DesktopWindow>> list)
        {
            ForgetWindows();
            Reset();
            var windows = list();
            // Never let a delayed observe select a different HWND at the same
            // Z-order index, even when the app and displayed titles coincide.
            if (lastWindowId > int.MaxValue - windows.Count) throw new Failure("limit");
            foreach (var window in windows) choices.Add(++lastWindowId, window);
            return choices.Select(item => item.Value.View(item.Key)).ToArray();
        }

        DesktopWindow SelectWindow(int id)
        {
            if (!choices.TryGetValue(id, out var window)) throw new Failure("scope");
            choices.Clear();
            choices.Add(id, window);
            window.Verify();
            return window;
        }

        object Observe(Dictionary<string, object> args)
        {
            Require(args, "mode", "windowId", "controls", "image");
            var mode = args["mode"] as string;
            if (mode != "guide" && mode != "rehearse" && mode != "operate") throw new Failure("invalid");
            if (!(args["controls"] is bool controls) || !(args["image"] is bool image)) throw new Failure("invalid");
            if ((!controls && !image) || (mode == "operate" && (!controls || !Takeover.Available))) throw new Failure("scope");

            var window = SelectWindow(Positive(args["windowId"]));
            var entries = new List<DesktopControl>();
            if (controls) {
                boundRoot ??= DesktopControl.Root(window);
                entries = DesktopControl.Scan(window, boundRoot);
                window.Verify();
            }
            var result = new Dictionary<string, object>();
            if (image) {
                var jpeg = WindowCapture.Jpeg(window.Handle, window.Bounds);
                window.Verify();
                if (controls) {
                    var fresh = DesktopControl.Scan(window, boundRoot);
                    if (fresh.Count != entries.Count || entries.Where((e, i) => !e.Matches(fresh[i], false)).Any())
                        throw new Failure("changed");
                    window.Verify();
                }
                result.Add("image", jpeg);
            }
            current = new Observation(window, entries, image, mode == "operate");
            result.Add("token", current.Token);
            result.Add("controls", entries.Select((entry, index) => entry.View(index)).ToArray());
            return result;
        }

        DesktopControl Recheck(Observation seen, int reference, bool after = false)
        {
            var old = seen.Entry(reference);
            seen.Target.Verify();
            var fresh = DesktopControl.Scan(seen.Target, boundRoot);
            if (fresh.Count < reference || !old.Matches(fresh[reference - 1], after)) throw new Failure("changed");
            seen.Target.Verify();
            return fresh[reference - 1];
        }

        void Mark(Dictionary<string, object> args)
        {
            var seen = current ?? throw new Failure("stale");
            bool region = args.ContainsKey("rect");
            Require(args, "token", region ? "rect" : "ref");
            seen.CheckToken(args["token"] as string);
            Rectangle rect;
            if (region) {
                if (!seen.HasImage) throw new Failure("scope");
                seen.Target.Verify();
                rect = DesktopPolicy.RelativeBounds(seen.Target.Bounds, args["rect"]);
                seen.Marked = 0;
            } else {
                int reference = Positive(args["ref"]);
                rect = Recheck(seen, reference).Bounds;
                seen.Marked = reference;
            }
            seen.Target.RequireVisible(rect);
            (outline ??= new DesktopOutline()).Show(rect);
            seen.Target.Verify();
            seen.CheckToken(args["token"] as string);
        }

#if KUNDIVE_M3_ACCEPTED
        BrowserGrant browser;

        sealed class BrowserGrant
        {
            [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
            static extern int AssocQueryString(uint flags, uint kind, string association, string verb, StringBuilder value, ref uint length);

            internal readonly string Token = Guid.NewGuid().ToString("N");
            internal readonly string Executable = Resolve();
            readonly Stopwatch age = Stopwatch.StartNew();

            static string Resolve()
            {
                // Query the default HTTPS executable, never its command line or a URL from IPC.
                var value = new StringBuilder(32768);
                uint length = (uint)value.Capacity;
                if (AssocQueryString(0x1000 /* IS_PROTOCOL */, 2 /* EXECUTABLE */, "https", "open", value, ref length) != 0)
                    throw new Failure("unavailable");
                string file = value.ToString();
                if (file.Length < 4 || file[1] != ':' || file[2] != '\\' || file.IndexOf(':', 2) >= 0 ||
                    !file.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ||
                    new DriveInfo(file.Substring(0, 3)).DriveType != DriveType.Fixed || !File.Exists(file)) throw new Failure("unsafe");
                return Path.GetFullPath(file);
            }

            internal void Check(string token)
            {
                if (token != Token) throw new Failure("stale");
                if (!string.Equals(Executable, Resolve(), StringComparison.OrdinalIgnoreCase)) throw new Failure("changed");
                if (age.ElapsedMilliseconds >= 30000) throw new Failure("expired");
            }
        }

        object OpenBrowser(Dictionary<string, object> args)
        {
            Require(args, "token");
            var grant = browser ?? throw new Failure("stale");
            browser = null;
            if (monitor == null) throw new Failure("stale");
            grant.Check(args["token"] as string);
            var start = new ProcessStartInfo(grant.Executable) {
                UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(grant.Executable)
            };
            start.EnvironmentVariables.Remove("KUNDIVE_PARENT_PID");
            if (!Wire.ParentAlive()) throw new Failure("stale");
            monitor.Check();
            // This terminal action intentionally hands over the foreground. Dispose
            // only our monitor and process handle; never stop the user's browser.
            monitor.Dispose();
            monitor = null;
            using var launched = Process.Start(start);
            return new { opened = launched != null };
        }

        void Arm(Dictionary<string, object> args)
        {
            Require(args, "token");
            if (browser != null) {
                browser.Check(args["token"] as string);
                monitor = new Takeover(parentPid);
                monitor.Check();
                return;
            }
            var seen = current ?? throw new Failure("stale");
            seen.CheckToken(args["token"] as string);
            if (!seen.Operable || seen.Armed || !seen.Entry(seen.Marked).Actionable ||
                DesktopPolicy.Dangerous(seen.Target.Title)) throw new Failure("unsafe");
            monitor = new Takeover(seen.Target, parentPid);
            seen.Target.Verify();
            outline.Clear();
            seen.CheckToken(args["token"] as string);
            monitor.Check();
            seen.Armed = true;
        }

        object Execute(Dictionary<string, object> args)
        {
            var seen = current ?? throw new Failure("stale");
            current = null; // Spend the entire observation even on validation failure.
            if (!seen.Operable || !seen.Armed || monitor == null) throw new Failure("stale");
            bool writing = args.ContainsKey("text");
            if (writing) Require(args, "token", "ref", "action", "text");
            else Require(args, "token", "ref", "action");
            var token = args["token"] as string;
            seen.CheckToken(token);
            int reference = Positive(args["ref"]);
            if (reference != seen.Marked) throw new Failure("stale");
            var action = args["action"] as string;
            string text = writing ? args["text"] as string : null;
            if (writing != (action == "setText") || (writing && !DesktopPolicy.ValidText(text)) ||
                !seen.Entry(reference).Allows(action)) throw new Failure("unsafe");
            monitor.Check();
            var live = Recheck(seen, reference);
            void Guard(bool beginFocus = false)
            {
                seen.CheckToken(token);
                if (!Wire.ParentAlive()) throw new Failure("stale");
                monitor.Check(beginFocus);
            }
            live.Perform(seen.Target, action, text, () => Guard(action == "focus"));
            try {
                bool verified = VerifyEffect(action, () => {
                    Guard();
                    var after = Recheck(seen, reference, true);
                    Guard();
                    bool matches = live.Verified(seen.Target, after, action, text, () => Guard());
                    seen.Target.Verify();
                    Guard();
                    return matches;
                });
                if (verified) return new { verified };
            } catch { /* An uncertain effect must not be retried. */ }
            ForgetWindows();
            return new { verified = false };
        }
#endif
        void Reset()
        {
            current = null;
#if KUNDIVE_M3_ACCEPTED
            browser = null;
#endif
            monitor?.Dispose();
            monitor = null;
            outline?.Clear();
        }

        public void Dispose()
        {
            monitor?.Dispose();
            outline?.Dispose();
        }
    }
}
