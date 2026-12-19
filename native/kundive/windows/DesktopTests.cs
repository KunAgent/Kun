using System;
using System.Collections.Generic;
using System.Drawing;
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

        public static void SelfTest()
        {
            foreach (var label in new[] { "密码输入", "PＡss-word", "account@example.com", "Keychain", "one time code" })
                Assert(DesktopPolicy.Sensitive(label));
            Assert(!DesktopPolicy.SafeTitle("Private Window") && DesktopPolicy.SafeTitle("Weekly report"));
            Assert(DesktopPolicy.UnsafeApp("WindowsTerminal") && DesktopPolicy.UnsafeApp("CredentialUIBroker"));
            Assert(DesktopPolicy.ValidText("月报") && DesktopPolicy.SafeToggle("Show Preview"));
            Assert(!DesktopPolicy.SafeToggle("Send") && !DesktopPolicy.SafeToggle("Publish preview"));
            foreach (var text in new[] { "cmd /c", "分享", "Title\r\nNext", "=1+2", "save", "a\u202eb", new string('z', 501) })
                Assert(!DesktopPolicy.ValidText(text));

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

            using var session = new DesktopSession(0);
            var empty = new Dictionary<string, object>();
            Reject("invalid", () => session.Handle("windows", new Dictionary<string, object> { ["pid"] = 1 }));
            Reject("stale", () => session.Handle("mark", empty));
            Reject("invalid", () => session.Handle("anything", empty));
#if KUNDIVE_M3_ACCEPTED
            Reject("stale", () => session.Handle("execute", empty));
#else
            Reject("scope", () => session.Handle("arm", empty));
            Reject("scope", () => session.Handle("execute", empty));
#endif
        }

        // Own only the non-activating test window. No global enumeration,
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
            var target = new DesktopWindow(hwnd, 0, 0);
            session.choices.Add(7, target);
            var request = new Dictionary<string, object> {
                ["windowId"] = 7, ["mode"] = "rehearse", ["image"] = true, ["controls"] = true
            };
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
            fixture.Invoke(form => ((TextBox)form.Controls[0]).UseSystemPasswordChar = true);
            Reject("unsafe", () => session.Handle("observe", request));
            fixture.Invoke(form => form.Text = "Replaced fixture");
            Reject("changed", () => session.Handle("observe", request));
        }
    }
}
