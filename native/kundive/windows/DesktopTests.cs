using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace KunDive
{
    internal sealed partial class DesktopSession
    {
        static void Assert(bool ok)
        {
            if (!ok) throw new Exception("Desktop assertion failed");
        }

        static void Reject(string expected, Action operation)
        {
            try { operation(); }
            catch (Failure error) when (error.Message == expected) { return; }
            throw new Exception("Expected desktop rejection");
        }

        // Pure checks: no HWND lookup, desktop access or input monitoring.
        internal static void PolicyTests()
        {
            foreach (var label in new[] { "密码输入", "PＡss-word", "account@example.com", "Keychain", "one time code" })
                Assert(DesktopPolicy.Sensitive(label));
            Assert(!DesktopPolicy.SafeTitle("Private Window") && DesktopPolicy.SafeTitle("Weekly report"));
            Assert(DesktopPolicy.UnsafeApp("WindowsTerminal") && DesktopPolicy.UnsafeApp("CredentialUIBroker"));
            Assert(DesktopPolicy.ValidText("月报") && DesktopPolicy.SafeToggle("Show Preview"));
            Assert(!DesktopPolicy.SafeToggle("Send") && !DesktopPolicy.SafeToggle("Publish preview"));
            foreach (var text in new[] { "cmd /c", "分享", "Title\r\nNext", "=1+2", "save", "a\u202eb", new string('z', 501) })
                Assert(!DesktopPolicy.ValidText(text));

            const string approved = "  中文月报，𠮷🙂Ａe\u0301 ";
            Assert(DesktopPolicy.ValidText(approved));
            Assert(DesktopPolicy.ExactText(approved, Encoding.UTF8.GetString(Encoding.UTF8.GetBytes(approved))));
            Assert(!DesktopPolicy.ExactText(approved, approved.Trim()));
            Assert(!DesktopPolicy.ExactText(approved, approved.Normalize()));
            Assert(!DesktopPolicy.ExactText(approved, approved.Replace("Ａ", "A")));
            int reads = 0;
            Assert(VerifyEffect("setText", () => DesktopPolicy.ExactText(approved, ++reads == 1 ? "旧值" : approved)) && reads == 2);
            reads = 0;
            Assert(!VerifyEffect("press", () => ++reads > 1) && reads == 1);
            reads = 0;
            Reject("stale", () => VerifyEffect("focus", () => { reads++; throw new Failure("stale"); }));
            Assert(reads == 1);
            Assert(DesktopPolicy.ValidText(new string('中', 498) + "𠮷"));
            foreach (var bad in new[] { "中\ud800", "\udfff文", "中\uFFFD", "中\U000E0061", "中\u200d", "中\0文",
                                       new string('中', 499) + "𠮷" }) Assert(!DesktopPolicy.ValidText(bad));

            var left = new DisplayLayout.Display((IntPtr)1, new Rectangle(-1920, -240, 1920, 1080), 144);
            var right = new DisplayLayout.Display((IntPtr)2, new Rectangle(0, 0, 2560, 1440), 96);
            var layout = new[] { left, right };
            Assert(!left.Equals(new DisplayLayout.Display((IntPtr)1, left.Bounds, 120)));
            Assert(DisplayLayout.Covers(layout, new Rectangle(-60, 0, 120, 20)));
            Assert(!DisplayLayout.Covers(layout, new Rectangle(-60, -1, 120, 20)));
            Assert(!DisplayLayout.Covers(layout, new Rectangle(10, -100, 20, 20)));
            Assert(!DisplayLayout.Covers(layout, new Rectangle(-1921, 0, 10, 20)));
            var across = DesktopPolicy.RelativeBounds(new Rectangle(-101, -50, 202, 201), new[] { .25, .25, .5, .5 });
            Assert(across == new Rectangle(-51, 0, 102, 101) && DisplayLayout.Covers(layout, across));
            var bounds = new Rectangle(-600, 0, 400, 160);
            Assert(DesktopPolicy.RelativeBounds(bounds, new object[] { 0m, 0.25, 0.25m, 0.5 }) ==
                new Rectangle(-600, 40, 100, 80));
            Reject("scope", () => DesktopPolicy.RelativeBounds(bounds, new[] { 0.0, 0.9, 1.0, 0.2 }));
            Reject("invalid", () => DesktopPolicy.RelativeBounds(bounds, new object[] { 0, true, 1, 1 }));
            Reject("invalid", () => Positive(1.0));
            Reject("invalid", () => Positive(-1));

            var input = new Takeover.Detector(100);
            Assert(input.Update(5, 100, false) == null && input.Active);
            Assert(input.Update(8, 91, false) == "takeover" && !input.Active);
            Assert(input.Update(9, 111, true) == null);
            input = new Takeover.Detector(1);
            Assert(input.Update(50, 2, true) == "takeover");
            Assert(input.Update(51, 3, true) == null && input.Update(55, 4, false) == null);
            Assert(input.Update(1050, 5, true) == "stop");
            input = new Takeover.Detector(0);
            Assert(input.Update(1, 1, true) == "takeover" && input.Update(2, 2, false) == null);
            Assert(input.Update(1002, 3, true) == null && !input.Waiting);

            var target = (IntPtr)11;
            var panel = (IntPtr)12;
            Reject("stale", () => new Takeover.Foreground(target, 1, 2, IntPtr.Zero, 0));
            Reject("stale", () => new Takeover.Foreground(target, 1, 2, (IntPtr)13, 1));
            Reject("stale", () => new Takeover.Foreground(target, 1, 2, target, 3));
            var front = new Takeover.Foreground(target, 1, 2, panel, 2);
            Assert(front.Accept(panel, 2) && !front.Accept(target, 1) && !front.Accept((IntPtr)13, 2));
            front.AllowFocus();
            Assert(!front.Accept(target, 3) && front.Accept(target, 1) && !front.Accept(panel, 2));
            input = new Takeover.Detector(7);
            Assert(input.Update(1, 7, false, false) == "takeover" && !input.Active);
            Assert(input.Update(2, 7, false, true) == null && !input.Active);
        }

        public static void SelfTest()
        {
            PolicyTests();
            var json = new JavaScriptSerializer();
            const string text = "标题 𠮷 🙂";
            var data = json.Deserialize<Dictionary<string, object>>(json.Serialize(new { text }));
            Assert(DesktopPolicy.ExactText(text, data["text"] as string));
            using var session = new DesktopSession(0);
            var empty = new Dictionary<string, object>();
            Reject("invalid", () => session.Handle("windows", new Dictionary<string, object> { ["pid"] = 1 }));
            Reject("stale", () => session.Handle("mark", empty));
            Reject("invalid", () => session.Handle("anything", empty));
            var seen = new Observation(null, new List<DesktopControl>(), false, false);
            session.current = seen;
            seen.Marked = 1;
            Reject("invalid", () => session.Handle("frame", empty));
            Reject("invalid", () => session.Handle("frame", new Dictionary<string, object> { ["windowId"] = 0 }));
            Reject("invalid", () => session.Handle("frame", new Dictionary<string, object> { ["windowId"] = 1, ["controls"] = false }));
            Reject("scope", () => session.Handle("frame", new Dictionary<string, object> { ["windowId"] = 1 }));
            Assert(session.current == seen && seen.Marked == 1);
            session.Handle("disarm", empty);
            Assert(session.current == null);
            Reject("stale", () => session.Handle("mark", new Dictionary<string, object> { ["token"] = seen.Token, ["ref"] = 1 }));
            session.current = seen;
            session.Enumerate(() => new List<DesktopWindow>());
            Assert(session.current == null && session.boundRoot == null);
            session.lastWindowId = int.MaxValue;
            Reject("limit", () => session.Enumerate(() => new List<DesktopWindow> { null }));
#if KUNDIVE_M3_ACCEPTED
            Reject("stale", () => session.Handle("execute", empty));
#else
            Reject("scope", () => session.Handle("arm", empty));
            Reject("scope", () => session.Handle("execute", empty));
#endif
        }

        // Own only non-activating test windows. No global enumeration,
        // permission requests, keyboard hooks or writes to foreign controls.
        public static void FixtureTest()
        {
            if (!Takeover.Interactive()) throw new Failure("permissions");
            using var fixture = new DesktopOutline(true);
            using var session = new DesktopSession(0);
            IntPtr hwnd = IntPtr.Zero;
            fixture.Invoke(form => {
                form.Text = "KunDive fixture";
                var area = Screen.PrimaryScreen.WorkingArea;
                form.Bounds = new Rectangle(area.X + 20, area.Y + 20, 320, 140);
                form.Controls.Add(new TextBox { Name = "title", AccessibleName = "Title", Text = "private draft",
                    Bounds = new Rectangle(20, 20, 240, 24), TabStop = false });
                form.Controls.Add(new CheckBox { Text = "Preview", Bounds = new Rectangle(20, 60, 160, 24) });
                form.Paint += (_, e) => e.Graphics.FillRectangle(Brushes.RoyalBlue, 245, 60, 48, 48);
                form.Show();
                form.Refresh();
                hwnd = form.Handle;
            });
            using var second = new DesktopOutline(true);
            IntPtr other = IntPtr.Zero;
            second.Invoke(form => {
                form.Text = "KunDive fixture"; // deliberately identical app and title
                var area = Screen.PrimaryScreen.WorkingArea;
                form.Bounds = new Rectangle(area.X + 20, area.Y + 190, 320, 140);
                form.Controls.Add(new TextBox { AccessibleName = "第二个标题", Text = "未分享的值",
                    Bounds = new Rectangle(20, 20, 240, 24) });
                form.Show();
                other = form.Handle;
            });
            var target = new DesktopWindow(hwnd, 0, 0);
            var next = new DesktopWindow(other, 0, 0);
            var request = new Dictionary<string, object> {
                ["mode"] = "rehearse", ["image"] = true, ["controls"] = true
            };
            int Select(DesktopWindow first, DesktopWindow last)
            {
                session.Enumerate(() => new List<DesktopWindow> { first, last });
                Assert(session.current == null && session.boundRoot == null);
                int id = session.choices.Single(pair => pair.Value == first).Key;
                request["windowId"] = id;
                return id;
            }
            int oldId = Select(target, next);
            var observed = (Dictionary<string, object>)session.Handle("observe", request);
            // Confirm the bytes came from the test window without exporting a screenshot.
            using (var stream = new System.IO.MemoryStream(Convert.FromBase64String((string)observed["image"])))
            using (var image = new Bitmap(stream)) {
                var pixel = image.GetPixel(269, 84);
                Assert(pixel.B > pixel.R + 60 && pixel.B > pixel.G + 40);
            }
            string summary = new JavaScriptSerializer().Serialize(observed["controls"]);
            Assert(summary.Contains("Title") && !summary.Contains("private draft"));
            int reference = session.current.Controls.FindIndex(entry => entry.Allows("setText")) + 1;
            Assert(reference > 0);
            var mark = new Dictionary<string, object> { ["token"] = observed["token"], ["ref"] = reference };
            session.Handle("mark", mark);
            fixture.Invoke(form => form.Controls[0].Left += 5);
            Reject("changed", () => session.Handle("mark", mark));
            Reject("stale", () => session.Handle("mark", mark));
            Assert(session.choices.Count == 0 && session.boundRoot == null);
            request["image"] = false;
            Assert(Select(next, target) != oldId);
            request["windowId"] = oldId;
            Reject("scope", () => session.Handle("observe", request));
            Select(target, next);
            session.Handle("observe", request);
            session.Handle("disarm", new Dictionary<string, object>());
            session.Handle("observe", request); // same-window continuation
            Select(next, target);
            var switched = (Dictionary<string, object>)session.Handle("observe", request);
            summary = new JavaScriptSerializer().Serialize(switched["controls"]);
            Assert(summary.Contains("第二个标题") && !summary.Contains("未分享的值") && !summary.Contains("Title"));
#if KUNDIVE_M3_ACCEPTED
            // Exercise the real ValuePattern and exact readback on our own
            // second form only. No external target, input monitor or focus.
            const string sample = "中文月报，𠮷🙂Ａe\u0301";
            int secondRef = session.current.Controls.FindIndex(entry => entry.Allows("setText")) + 1;
            Assert(secondRef > 0);
            var seen = session.current;
            void CheckOwned()
            {
                Assert(seen.Target == next && next.Handle == other && next.Pid == System.Diagnostics.Process.GetCurrentProcess().Id);
                next.Verify();
            }
            CheckOwned();
            var editable = session.Recheck(seen, secondRef);
            editable.Perform(next, "setText", sample, CheckOwned);
            Assert(VerifyEffect("setText", () => editable.Verified(next,
                session.Recheck(seen, secondRef, true), "setText", sample, CheckOwned)));
            string firstValue = null, secondValue = null;
            fixture.Invoke(form => firstValue = form.Controls[0].Text);
            second.Invoke(form => secondValue = form.Controls[0].Text);
            Assert(firstValue == "private draft" && DesktopPolicy.ExactText(sample, secondValue));
#endif
            Reject("stale", () => session.Handle("mark", mark));
            Select(target, next);
            fixture.Invoke(form => ((TextBox)form.Controls[0]).UseSystemPasswordChar = true);
            Reject("unsafe", () => session.Handle("observe", request));
            Select(target, next);
            fixture.Invoke(form => form.Text = "Replaced fixture");
            Reject("changed", () => session.Handle("observe", request));
        }
    }
}
