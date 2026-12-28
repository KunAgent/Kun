using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace KunDive
{
    internal sealed class Failure : Exception
    {
        internal Failure(string code) : base(code) { }
    }

    // Commands and speech are separate process modes. Only the parent owns the
    // pipes. No model credentials, arbitrary command lines or log files.
    internal static class Wire
    {
        static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        static readonly Stream Output = Console.OpenStandardOutput();
        static readonly BlockingCollection<string> Lines = new BlockingCollection<string>(16);
        static readonly Stopwatch Heartbeat = Stopwatch.StartNew();
        static long lastPing;
        static IntPtr parent;
        static volatile bool detached;

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern IntPtr OpenProcess(uint access, bool inheritHandle, int id);
        [DllImport("kernel32.dll")]
        static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

        // Hold the original process object instead of looking up a potentially
        // recycled PID on every watchdog tick. No right to mutate that process.
        public static int Attach(bool desktop, bool speaker = false)
        {
            if (!int.TryParse(Environment.GetEnvironmentVariable("KUNDIVE_PARENT_PID"),
                    NumberStyles.None, CultureInfo.InvariantCulture, out int pid) || pid <= 0 ||
                    pid == Process.GetCurrentProcess().Id || !Console.IsInputRedirected || !Console.IsOutputRedirected)
                throw new Failure("unavailable");
            parent = OpenProcess(0x00100000, false, pid); // SYNCHRONIZE
            if (!ParentAlive()) throw new Failure("unavailable");
            Ping();
            new Thread(() => {
                for (;;) {
                    Thread.Sleep(200);
                    if (!ParentAlive() || (desktop && Heartbeat.ElapsedMilliseconds - Interlocked.Read(ref lastPing) >= 15000))
                        Exit(0);
                }
            }) { IsBackground = true }.Start();
            new Thread(() => ReadInput(desktop ? 16384 : speaker ? 6144 : 16)) { IsBackground = true }.Start();
            return pid;
        }

        public static bool ParentAlive() => !detached && parent != IntPtr.Zero &&
            WaitForSingleObject(parent, 0) == 0x102;
        public static void Ping() => Interlocked.Exchange(ref lastPing, Heartbeat.ElapsedMilliseconds);
        public static void Exit(int code) { detached = true; Environment.Exit(code); }

        static void ReadInput(int limit)
        {
            try {
                using var stream = new BufferedStream(Console.OpenStandardInput());
                var line = new byte[limit];
                int count = 0, b;
                while ((b = stream.ReadByte()) != -1) {
                    if (b == 10) {
                        if (count == 0 || !Lines.TryAdd(Utf8.GetString(line, 0, count))) break;
                        count = 0;
                    } else {
                        if (count == limit) break;
                        line[count++] = (byte)b;
                    }
                }
            } catch { /* EOF, invalid UTF-8 and broken pipes all detach. */ }
            Exit(0);
        }

        public static string ReadLine() => Lines.Take();

        public static void Send(object value)
        {
            lock (Output) {
                try {
                    byte[] bytes = Utf8.GetBytes(new JavaScriptSerializer().Serialize(value) + "\n");
                    if (bytes.Length > 2097152) throw new Failure("limit");
                    Output.Write(bytes, 0, bytes.Length);
                    Output.Flush();
                } catch { Exit(1); }
            }
        }
    }

    internal static class Program
    {
        static void Desktop()
        {
            using var session = new DesktopSession(Wire.Attach(true));
            var json = new JavaScriptSerializer { MaxJsonLength = 16384, RecursionLimit = 8 };
            for (;;) {
                var request = json.Deserialize<Dictionary<string, object>>(Wire.ReadLine());
                // A priority heartbeat may overtake an already numbered request.
                if (request == null || !request.TryGetValue("id", out var seq) || !(seq is int id) || id <= 0 ||
                    !request.TryGetValue("op", out var name) || !(name is string op)) throw new Failure("invalid");
                request.Remove("id");
                request.Remove("op");
                try {
                    object result;
                    if (op == "ping") {
                        if (request.Count != 0) throw new Failure("invalid");
                        Wire.Ping();
                        result = new { version = 2 };
                    } else result = session.Handle(op, request);
                    Wire.Send(new { id, ok = true, result });
                } catch (Failure error) {
                    Wire.Send(new { id, ok = false, error = error.Message });
                } catch {
                    Wire.Send(new { id, ok = false, error = "unavailable" });
                }
            }
        }

        static void Speech(Action action)
        {
            Exception failure = null;
            var thread = new Thread(() => {
                try { action(); } catch (Exception ex) { failure = ex; }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            thread.Join();
            if (failure != null) throw new Failure("unavailable");
        }

        [MTAThread]
        static int Main(string[] args)
        {
            try {
                if (args.Length == 0) Desktop();
                else if (args.Length == 2 && args[0] == "--speak" && args[1].Length <= 32) {
                    Wire.Attach(false, speaker: true);
                    Speech(() => SpeechHost.Speak(args[1]));
                } else if (args.Length == 2 && args[1].Length <= 32 &&
                        (args[0] == "--speech-status" || args[0] == "--drive" || args[0] == "--dictate")) {
                    if (args[0] != "--speech-status") Wire.Attach(false);
                    Speech(() => SpeechHost.Run(args[0], args[1]));
                } else if (args.Length == 1 && args[0] == "--self-test") {
                    SpeechHost.SelfTest();
                    DesktopSession.SelfTest();
                    WindowCapture.SelfTest();
                    Wire.Send(new { status = "passed" });
                } else if (args.Length == 1 && args[0] == "--speech-fixture") {
                    Speech(SpeechHost.FixtureTest);
                } else if (args.Length == 1 && args[0] == "--fixture-test") {
                    DesktopSession.FixtureTest();
#if KUNDIVE_M3_ACCEPTED
                    Wire.Send(new { status = "passed", verifiedText = true });
#else
                    Wire.Send(new { status = "passed" });
#endif
                } else return 2;
                return 0;
            } catch {
                // API errors may contain window titles, local paths or input data.
                return 1;
            }
        }
    }
}
