using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;

namespace KunDive
{
    // A single HWND renders into an in-memory bitmap. Never crop the desktop,
    // even if the app declines WM_PRINT or produces an empty accelerated surface.
    internal static class WindowCapture
    {
        [DllImport("user32.dll")]
        static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);

        internal static bool Available => Environment.OSVersion.Version.Major >= 10 && Takeover.Interactive();

        public static string Jpeg(IntPtr hwnd, Rectangle bounds)
        {
            if (!Available) throw new Failure("permissions");
            if (hwnd == IntPtr.Zero || bounds.Width < 40 || bounds.Height < 30 ||
                (long)bounds.Width * bounds.Height > 24000000) throw new Failure("limit");
            using var source = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(source)) {
                g.Clear(Color.Black);
                var dc = g.GetHdc();
                try {
                    if (!PrintWindow(hwnd, dc, 2 /* PW_RENDERFULLCONTENT */)) throw new Failure("unavailable");
                } finally { g.ReleaseHdc(dc); }
            }
            return Encode(source);
        }

        static string Encode(Bitmap source)
        {
            double scale = Math.Min(1, 1920.0 / Math.Max(source.Width, source.Height));
            int width = (int)Math.Round(source.Width * scale), height = (int)Math.Round(source.Height * scale);
            if (width < 16 || height < 16) throw new Failure("limit");
            using var resized = new Bitmap(width, height, PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(resized)) {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.DrawImage(source, new Rectangle(0, 0, width, height));
            }
            var first = resized.GetPixel(0, 0);
            int detail = 0;
            for (int y = 0; y < height; y += Math.Max(1, height / 64))
                for (int x = 0; x < width; x += Math.Max(1, width / 64)) {
                    var pixel = resized.GetPixel(x, y);
                    if (Math.Abs(pixel.R - first.R) + Math.Abs(pixel.G - first.G) +
                        Math.Abs(pixel.B - first.B) > 24) detail++;
                }
            if (detail < 8) throw new Failure("unsafe");
            var jpeg = ImageCodecInfo.GetImageEncoders().Single(c => c.FormatID == ImageFormat.Jpeg.Guid);
            foreach (long quality in new long[] { 82, 65, 45 }) {
                using var stream = new MemoryStream();
                using var options = new EncoderParameters(1);
                options.Param[0] = new EncoderParameter(Encoder.Quality, quality);
                resized.Save(stream, jpeg, options);
                if (stream.Length <= 1048576) return Convert.ToBase64String(stream.ToArray());
            }
            throw new Failure("limit");
        }

        public static void SelfTest()
        {
            using var bitmap = new Bitmap(2200, 320);
            using (var g = Graphics.FromImage(bitmap)) g.Clear(Color.Black);
            bool blocked = false;
            try { Encode(bitmap); } catch (Failure ex) { blocked = ex.Message == "unsafe"; }
            if (!blocked) throw new Exception("Blank image");
            using (var g = Graphics.FromImage(bitmap)) g.FillRectangle(Brushes.White, 120, 50, 560, 200);
            var bytes = Convert.FromBase64String(Encode(bitmap));
            using var stream = new MemoryStream(bytes);
            using var jpeg = Image.FromStream(stream);
            if (jpeg.Width != 1920 || jpeg.Height != 279 || bytes.Length > 1048576) throw new Exception("Dimensions");
        }
    }
}
