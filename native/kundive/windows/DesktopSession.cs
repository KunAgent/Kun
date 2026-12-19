using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Windows.Automation;

namespace KunDive
{
    internal sealed partial class DesktopSession : IDisposable
    {
        readonly int parentPid;
        Dictionary<int, DesktopWindow> choices = new Dictionary<int, DesktopWindow>();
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

        static object Permissions()
        {
            bool available = Takeover.Interactive();
            return new { accessibility = available, screen = available && WindowCapture.Available,
                         input = available && Takeover.Available };
        }

        public object Handle(string op, Dictionary<string, object> args)
        {
            try {
                if (monitor != null && op != "execute" && op != "clear" && op != "disarm") throw new Failure("stale");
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
                        Reset();
                        choices.Clear();
                        boundRoot = null;
                        if (!Takeover.Interactive()) throw new Failure("permissions");
                        choices = DesktopWindow.List(parentPid);
                        return choices.Select(item => item.Value.View(item.Key)).ToArray();
                    case "observe": Reset(); return Observe(args);
                    case "mark": Mark(args); return null;
                    case "clear":
                    case "disarm": Require(args); Reset(); return null;
#if KUNDIVE_M3_ACCEPTED
                    case "arm": Arm(args); return null;
                    case "execute": return Execute(args);
#else
                    case "arm":
                    case "execute": throw new Failure("scope");
#endif
                    default: throw new Failure("invalid");
                }
            } catch {
                Reset();
                throw;
            }
        }

        object Observe(Dictionary<string, object> args)
        {
            Require(args, "mode", "windowId", "controls", "image");
            var mode = args["mode"] as string;
            if (mode != "guide" && mode != "rehearse" && mode != "operate") throw new Failure("invalid");
            if (!(args["controls"] is bool controls) || !(args["image"] is bool image)) throw new Failure("invalid");
            if ((!controls && !image) || (mode == "operate" && (!controls || !Takeover.Available))) throw new Failure("scope");

            int id = Positive(args["windowId"]);
            if (!choices.TryGetValue(id, out var window)) throw new Failure("scope");
            choices.Clear();
            choices.Add(id, window);
            window.Verify();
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
            (outline ??= new DesktopOutline()).Show(rect);
        }

#if KUNDIVE_M3_ACCEPTED
        void Arm(Dictionary<string, object> args)
        {
            Require(args, "token");
            var seen = current ?? throw new Failure("stale");
            seen.CheckToken(args["token"] as string);
            if (!seen.Operable || seen.Armed || !seen.Entry(seen.Marked).Actionable ||
                DesktopPolicy.Dangerous(seen.Target.Title)) throw new Failure("unsafe");
            seen.Target.Verify();
            outline.Clear();
            monitor = new Takeover();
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
            live.Perform(action, text, () => {
                seen.Target.Verify();
                seen.CheckToken(token);
                monitor.Check();
                if (!Wire.ParentAlive()) throw new Failure("stale");
            });
            try {
                monitor.Check();
                var after = Recheck(seen, reference, true);
                bool verified = live.Verified(after, action, text);
                monitor.Check();
                return new { verified };
            } catch {
                return new { verified = false };
            }
        }
#endif
        void Reset()
        {
            current = null;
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
