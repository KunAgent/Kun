using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;

namespace KunDive
{
    // UIA, GetWindowRect and the outline must all use physical desktop pixels.
    // GetDpiForWindow alone can stay at 96 for a DPI-unaware target.
    internal static class DisplayLayout
    {
        [StructLayout(LayoutKind.Sequential)]
        struct Info
        {
            public int Size, Left, Top, Right, Bottom, WorkLeft, WorkTop, WorkRight, WorkBottom, Flags;
        }
        delegate bool Callback(IntPtr display, IntPtr dc, IntPtr rect, IntPtr state);
        [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, Callback callback, IntPtr state);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr display, ref Info info);
        [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr display, int kind, out uint x, out uint y);
        [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
        [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);

        internal static bool PhysicalPixels => GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()) == 2;

        internal readonly struct Display
        {
            internal readonly IntPtr Handle;
            internal readonly Rectangle Bounds;
            readonly uint dpi;

            internal Display(IntPtr handle, Rectangle bounds, uint dpi)
            {
                Handle = handle;
                Bounds = bounds;
                this.dpi = dpi;
            }
        }

        internal static Display[] Read()
        {
            if (!PhysicalPixels) throw new Failure("changed");
            var displays = new List<Display>();
            bool ok = EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (display, dc, rect, state) => {
                var info = new Info { Size = Marshal.SizeOf<Info>() };
                if (!GetMonitorInfo(display, ref info) || info.Right <= info.Left || info.Bottom <= info.Top ||
                    GetDpiForMonitor(display, 0 /* MDT_EFFECTIVE_DPI */, out uint x, out uint y) != 0 || x == 0 || x != y)
                    return false;
                displays.Add(new Display(display, Rectangle.FromLTRB(info.Left, info.Top, info.Right, info.Bottom), x));
                return true;
            }, IntPtr.Zero);
            if (!ok || displays.Count == 0) throw new Failure("changed");
            return displays.OrderBy(d => d.Handle.ToInt64()).ToArray();
        }

        // VirtualScreen includes holes between monitors. Require the entire
        // approved mark to be on real screens, including across a shared edge.
        internal static bool Covers(Display[] displays, Rectangle rect)
        {
            if (rect.Width <= 0 || rect.Height <= 0) return false;
            long remaining = (long)rect.Width * rect.Height;
            for (int i = 0; i < displays.Length; i++) {
                var part = Rectangle.Intersect(displays[i].Bounds, rect);
                if (part.Width <= 0 || part.Height <= 0) continue;
                for (int j = 0; j < i; j++)
                    if (part.IntersectsWith(displays[j].Bounds)) return false;
                remaining -= (long)part.Width * part.Height;
            }
            return remaining == 0;
        }
    }
}
