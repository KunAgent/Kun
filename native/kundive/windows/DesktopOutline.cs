using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace KunDive
{
    // This message pump is independent of the MTA worker doing UI Automation.
    // The helper never steals focus or consumes input intended for the user.
    internal sealed class DesktopOutline : IDisposable
    {
        sealed class PassiveWindow : Form
        {
            protected override bool ShowWithoutActivation => true;
            protected override CreateParams CreateParams {
                get {
                    var cp = base.CreateParams;
                    cp.ExStyle &= ~0x40000; // no taskbar entry
                    cp.ExStyle |= 0x08000000 | 0x80 | 0x20; // NOACTIVATE | TOOLWINDOW | TRANSPARENT
                    return cp;
                }
            }
        }

        readonly Thread thread;
        readonly Form form;

        internal DesktopOutline(bool fixture = false)
        {
            using var ready = new ManualResetEventSlim();
            Form window = null;
            thread = new Thread(() => {
                try {
                    using var panel = new PassiveWindow { AutoScaleMode = AutoScaleMode.None,
                        FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual };
                    if (!fixture) {
                        panel.TopMost = true;
                        panel.BackColor = panel.TransparencyKey = Color.Magenta;
                        panel.Paint += (_, e) => {
                            using var pen = new Pen(Color.DarkOrange, 3);
                            e.Graphics.DrawRectangle(pen, 2, 2, panel.Width - 5, panel.Height - 5);
                        };
                    }
                    _ = panel.Handle;
                    window = panel;
                    ready.Set();
                    Application.Run();
                } catch {
                    if (window == null) ready.Set();
                    else Wire.Exit(1);
                }
            }) { IsBackground = true };
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            ready.Wait();
            form = window ?? throw new Failure("unavailable");
        }

        internal void Invoke(Action<Form> action) => form.Invoke(action, form);

        internal void Show(Rectangle rect)
        {
            var expected = Rectangle.Inflate(rect, 3, 3);
            bool placed = false;
            Invoke(panel => {
                if (!DisplayLayout.PhysicalPixels) return;
                panel.Bounds = expected;
                panel.Show();
                // A cross-monitor WM_DPICHANGED can suggest a resized rectangle.
                if (panel.Bounds != expected) panel.Bounds = expected;
                panel.Refresh();
                placed = panel.Visible && panel.Bounds == expected;
            });
            if (!placed) throw new Failure("changed");
        }

        internal void Clear() => Invoke(panel => panel.Hide());

        public void Dispose()
        {
            Invoke(panel => { panel.Hide(); Application.ExitThread(); });
            thread.Join(1000);
        }
    }
}
