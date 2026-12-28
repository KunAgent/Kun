using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace KunDive
{
    // A timestamp change is enough to yield. Do not hook the keyboard,
    // intercept input, read typed characters or sample pointer positions.
    internal sealed class Takeover : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        struct InputStamp { public uint Size, Tick; }
        [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref InputStamp stamp);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder buffer, int bytes, out int needed);

        internal static bool Interactive()
        {
            if (!Environment.UserInteractive) return false;
            var desktop = OpenInputDesktop(0, false, 1 /* DESKTOP_READOBJECTS */);
            if (desktop == IntPtr.Zero) return false;
            try {
                var name = new StringBuilder(128);
                return GetUserObjectInformation(desktop, 2 /* UOI_NAME */, name, name.Capacity * 2, out _) &&
                    string.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
            } finally { CloseDesktop(desktop); }
        }

        static bool Read(out uint tick)
        {
            var stamp = new InputStamp { Size = 8 };
            bool ok = GetLastInputInfo(ref stamp);
            tick = stamp.Tick;
            return ok;
        }

        internal static bool Available {
            get {
#if KUNDIVE_M3_ACCEPTED
                return Interactive() && Read(out _);
#else
                return false;
#endif
            }
        }

        // Approval can leave the panel in front. A background UIA write is
        // addressed directly; only an approved focus may move the foreground.
        internal sealed class Foreground
        {
            readonly IntPtr target;
            readonly int targetPid;
            IntPtr expected;
            int expectedPid;
            bool allowingFocus;

            internal Foreground(IntPtr target, int targetPid, int parentPid, IntPtr front, int pid)
            {
                if (front == IntPtr.Zero || pid <= 0 || (front == target ? pid != targetPid : pid != parentPid))
                    throw new Failure("stale");
                this.target = target;
                this.targetPid = targetPid;
                expected = front;
                expectedPid = pid;
            }

            internal void AllowFocus() => allowingFocus = true;

            internal bool Accept(IntPtr front, int pid)
            {
                if (front == expected && pid == expectedPid) return true;
                if (!allowingFocus || front != target || pid != targetPid) return false;
                expected = target;
                expectedPid = targetPid;
                return true;
            }
        }

        internal static bool InFront(DesktopWindow target) => GetForegroundWindow() == target.Handle;

        internal sealed class Detector
        {
            readonly uint baseline;
            bool held;
            long first = -1;
            internal bool Active { get; private set; } = true;
            internal bool Waiting => first >= 0;

            internal Detector(uint baseline) { this.baseline = baseline; }

            internal string Update(long now, uint tick, bool escape, bool foregroundOk = true)
            {
                bool pressed = escape && !held;
                held = escape;
                if (Waiting) {
                    if (now - first > 1000) first = -1;
                    else if (pressed) { first = -1; return "stop"; }
                    return null;
                }
                // LASTINPUTINFO.dwTime is not monotonic. Compare for inequality.
                if (!Active || (tick == baseline && !pressed && foregroundOk)) return null;
                Active = false;
                if (pressed) first = now;
                return "takeover";
            }
        }

        readonly object gate = new object();
        readonly Stopwatch clock;
        readonly Detector detector;
        readonly Foreground foreground;
        readonly Timer timer;
        bool disposed;

        internal Takeover(DesktopWindow target, int parentPid) : this(target.Handle, target.Pid, parentPid) { }

        // Before a launch there is no target HWND. Only the original foreground
        // window belonging to the panel's process may retain control.
        internal Takeover(int parentPid) : this(IntPtr.Zero, 0, parentPid) { }

        Takeover(IntPtr target, int targetPid, int parentPid)
        {
            if (!Read(out uint stamp) || !Available || EscapeDown()) throw new Failure("permissions");
            var front = GetForegroundWindow();
            if (GetWindowThreadProcessId(front, out int pid) == 0) throw new Failure("stale");
            foreground = new Foreground(target, targetPid, parentPid, front, pid);
            detector = new Detector(stamp);
            clock = Stopwatch.StartNew();
            timer = new Timer(_ => Poll(), null, Timeout.Infinite, Timeout.Infinite);
            timer.Change(10, 10);
        }

        static bool EscapeDown() => (GetAsyncKeyState(0x1B) & 0x8000) != 0;

        void Poll()
        {
            lock (gate) {
                if (disposed || (!detector.Active && !detector.Waiting)) return;
                if (!Interactive() || !Read(out uint tick) || (detector.Active && clock.ElapsedMilliseconds >= 5000)) {
                    Dispose();
                    Wire.Send(new { @event = "lost" });
                    return;
                }
                var front = GetForegroundWindow();
                bool ok = GetWindowThreadProcessId(front, out int pid) != 0 && foreground.Accept(front, pid);
                var kind = detector.Update(clock.ElapsedMilliseconds, tick, EscapeDown(), ok);
                if (kind != null) Wire.Send(new { @event = kind });
                if (!detector.Active && !detector.Waiting) Dispose();
            }
        }

        internal bool TakenOver { get { lock (gate) return !detector.Active; } }

        internal void Check(bool beginFocus = false)
        {
            lock (gate) {
                Poll();
                if (disposed || !detector.Active) throw new Failure("stale");
                if (beginFocus) foreground.AllowFocus();
            }
        }

        public void Dispose()
        {
            lock (gate) {
                disposed = true;
                timer.Dispose();
            }
        }
    }
}
