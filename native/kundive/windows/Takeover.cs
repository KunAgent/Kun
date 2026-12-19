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

        internal sealed class Detector
        {
            readonly uint baseline;
            bool held;
            long first = -1;
            internal bool Active { get; private set; } = true;
            internal bool Waiting => first >= 0;

            internal Detector(uint baseline) { this.baseline = baseline; }

            internal string Update(long now, uint tick, bool escape)
            {
                bool pressed = escape && !held;
                held = escape;
                if (Waiting) {
                    if (now - first > 1000) first = -1;
                    else if (pressed) { first = -1; return "stop"; }
                    return null;
                }
                // LASTINPUTINFO.dwTime is not monotonic. Compare for inequality.
                if (!Active || (tick == baseline && !pressed)) return null;
                Active = false;
                if (pressed) first = now;
                return "takeover";
            }
        }

        readonly object gate = new object();
        readonly Stopwatch clock;
        readonly Detector detector;
        readonly Timer timer;
        bool disposed;

        internal Takeover()
        {
            if (!Available || !Read(out uint stamp) || EscapeDown()) throw new Failure("permissions");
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
                var kind = detector.Update(clock.ElapsedMilliseconds, tick, EscapeDown());
                if (kind != null) Wire.Send(new { @event = kind });
                if (!detector.Active && !detector.Waiting) Dispose();
            }
        }

        internal void Check()
        {
            lock (gate) {
                Poll();
                if (disposed || !detector.Active) throw new Failure("stale");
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
