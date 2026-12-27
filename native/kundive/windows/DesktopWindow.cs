using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

namespace KunDive
{
    // The panel sees only a short-lived ID. Process and native identifiers
    // never leave this helper. Check the binding both before and after capture.
    internal sealed class DesktopWindow
    {
        [StructLayout(LayoutKind.Sequential)]
        struct NativeRect { public int Left, Top, Right, Bottom; }
        delegate bool Callback(IntPtr window, IntPtr state);
        [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr state);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out NativeRect rect);
        [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
        [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int kind,
            out uint elevated, int size, out int returned);

        static readonly int Self = Process.GetCurrentProcess().Id;

        // Even if the caller is elevated, never enumerate or automate another
        // user's app or an elevated target. No impersonation or privilege request.
        static bool SameUser(int pid)
        {
            if (pid == Self) return true; // Only reachable from the self-owned fixture.
            var process = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
            if (process == IntPtr.Zero) return false;
            try {
                if (!OpenProcessToken(process, 8 /* TOKEN_QUERY */, out var token)) return false;
                try {
                    if (!GetTokenInformation(token, 20 /* TokenElevation */, out uint elevated, 4, out int size) ||
                        size != 4 || elevated != 0) return false;
                    using var caller = WindowsIdentity.GetCurrent(TokenAccessLevels.Query);
                    using var owner = new WindowsIdentity(token);
                    return caller.User != null && caller.User.Equals(owner.User);
                } finally { CloseHandle(token); }
            } finally { CloseHandle(process); }
        }

        internal readonly IntPtr Handle;
        internal readonly int Pid;
        internal readonly string Title, App;
        internal readonly Rectangle Bounds;
        readonly string windowClass;
        readonly DateTime launch;
        readonly uint thread, dpi;
        readonly IntPtr monitor;
        readonly DisplayLayout.Display[] displays;

        internal static List<DesktopWindow> List(int parentPid)
        {
            var windows = new List<DesktopWindow>();
            var layout = DisplayLayout.Read();
            var elapsed = Stopwatch.StartNew();
            EnumWindows((hwnd, _) => {
                try {
                    windows.Add(new DesktopWindow(hwnd, parentPid, Self, layout));
                } catch {
                    // Inaccessible, sensitive, invisible or closing windows
                    // must not be offered, even if another app is usable.
                }
                return windows.Count < DesktopPolicy.Limit && elapsed.ElapsedMilliseconds < 4000;
            }, IntPtr.Zero);
            return windows;
        }

        internal DesktopWindow(IntPtr hwnd, int parentPid, int self, DisplayLayout.Display[] layout = null)
        {
            thread = GetWindowThreadProcessId(hwnd, out int pid);
            if (thread == 0 || pid <= 0 || pid == parentPid || pid == self ||
                !IsWindowVisible(hwnd) || !IsWindowEnabled(hwnd) || IsIconic(hwnd) ||
                GetWindow(hwnd, 4 /* GW_OWNER */) != IntPtr.Zero ||
                DwmGetWindowAttribute(hwnd, 14 /* DWMWA_CLOAKED */, out int cloaked, 4) != 0 || cloaked != 0 ||
                (GetWindowDisplayAffinity(hwnd, out uint affinity) && affinity != 0) || !SameUser(pid)) throw new Failure("scope");
            Handle = hwnd;
            Pid = pid;
            var buffer = new StringBuilder(514);
            int length = GetWindowText(hwnd, buffer, buffer.Capacity);
            if (length <= 0 || length == buffer.Capacity - 1) throw new Failure("scope");
            Title = buffer.ToString();
            if (!DesktopPolicy.SafeTitle(Title)) throw new Failure("unsafe");
            if (GetClassName(hwnd, buffer, buffer.Capacity) == 0) throw new Failure("scope");
            windowClass = buffer.ToString();
            if (windowClass == "#32770" || windowClass == "ConsoleWindowClass" || windowClass == "Progman" ||
                windowClass == "WorkerW" || windowClass == "Shell_TrayWnd") throw new Failure("scope");
            using (var process = Process.GetProcessById(pid)) {
                App = process.ProcessName;
                if (DesktopPolicy.UnsafeApp(App)) throw new Failure("unsafe");
                launch = process.StartTime.ToUniversalTime();
            }
            displays = layout ?? DisplayLayout.Read();
            dpi = GetDpiForWindow(hwnd);
            monitor = MonitorFromWindow(hwnd, 0);
            if (dpi == 0 || monitor == IntPtr.Zero || !displays.Any(d => d.Handle == monitor) ||
                !GetWindowRect(hwnd, out var rect)) throw new Failure("changed");
            Bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
            if (Bounds.Width < 40 || Bounds.Width > 16384 || Bounds.Height < 30 || Bounds.Height > 16384 ||
                GetWindowThreadProcessId(hwnd, out int livePid) != thread || pid != livePid) throw new Failure("changed");
        }

        static string Prefix(string text, int max)
        {
            if (text.Length <= max) return text;
            return text.Substring(0, char.IsHighSurrogate(text[max - 1]) ? max - 1 : max);
        }

        internal object View(int id) => new { id, app = Prefix(App, 80), title = Prefix(Title, 120) };

        internal void RequireVisible(Rectangle rect)
        {
            if (!Bounds.Contains(rect) || !DisplayLayout.Covers(displays, rect)) throw new Failure("changed");
        }

        internal void Verify()
        {
            if (!Takeover.Interactive()) throw new Failure("permissions");
            var live = new DesktopWindow(Handle, 0, 0);
            if (Handle != live.Handle || Pid != live.Pid || thread != live.thread || launch != live.launch || App != live.App ||
                Title != live.Title || windowClass != live.windowClass || Bounds != live.Bounds ||
                dpi != live.dpi || monitor != live.monitor || !displays.SequenceEqual(live.displays)) throw new Failure("changed");
        }
    }
}
