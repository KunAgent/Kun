using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Threading.Tasks;

namespace KunDive
{
    // Each invocation owns a single in-process SAPI recognizer. It never
    // controls the shared Windows voice UI or changes the default language.
    internal static class SpeechHost
    {
        public static void SelfTest() => SpeechStream.SelfTest();

        private static RecognizerInfo[] Installed()
        {
            // Other vendors can also register SAPI engines. Don't choose one
            // implicitly when the user selected the Windows system service.
            return SpeechRecognitionEngine.InstalledRecognizers()
                .Where(info => !string.IsNullOrEmpty(info.Culture.Name) &&
                    (info.Id.StartsWith("MS-", StringComparison.OrdinalIgnoreCase) ||
                     info.Name.StartsWith("Microsoft ", StringComparison.OrdinalIgnoreCase) ||
                     info.AdditionalInfo.TryGetValue("Vendor", out string vendor) &&
                     vendor.StartsWith("Microsoft", StringComparison.OrdinalIgnoreCase))).ToArray();
        }

        // One plain-text utterance, never SSML, voice commands or a network fallback.
        public static void Speak(string language)
        {
            string text = Wire.ReadLine();
            if (string.IsNullOrWhiteSpace(text) || text.Length > 1500 || text.Any(char.IsControl))
                throw new Failure("unavailable");
            using var voice = new SpeechSynthesizer();
            var voices = voice.GetInstalledVoices().Where(v => v.Enabled &&
                v.VoiceInfo.Name.StartsWith("Microsoft ", StringComparison.OrdinalIgnoreCase)).ToArray();
            string locale = SpeechStream.Match(SpeechStream.PreferredLocale(language),
                voices.Select(v => v.VoiceInfo.Culture.Name).ToArray());
            var chosen = voices.FirstOrDefault(v => v.VoiceInfo.Culture.Name == locale);
            if (chosen == null) throw new Failure("unavailable");
            voice.SelectVoice(chosen.VoiceInfo.Name);
            if (voice.Voice.Id != chosen.VoiceInfo.Id || !Wire.ParentAlive()) throw new Failure("unavailable");
            voice.SetOutputToDefaultAudioDevice();
            voice.Speak(text);
        }

        public static void Run(string mode, string language)
        {
            string preferred = SpeechStream.PreferredLocale(language);
            RecognizerInfo[] installed;
            try { installed = Installed(); }
            catch { installed = Array.Empty<RecognizerInfo>(); }
            string[] languages = installed.Select(info => info.Culture.Name)
                .Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(name => name, StringComparer.Ordinal).ToArray();
            string match = SpeechStream.Match(preferred, languages);
            if (mode == "--speech-status")
            {
                Wire.Send(new { supported = match != null, locale = match ?? preferred, languages });
                return;
            }
            if (match == null || (mode != "--dictate" && mode != "--drive"))
            {
                Wire.Send(new { type = "error", code = "unavailable" });
                return;
            }

            bool drive = mode == "--drive";
            var stream = new SpeechStream(drive, match, Wire.Send);
            try
            {
                using var engine = new SpeechRecognitionEngine(installed.First(info => info.Culture.Name == match));
                engine.LoadGrammar(new DictationGrammar());
                // Some SAPI engines supply their own endpoint timing.
                try
                {
                    engine.EndSilenceTimeout = TimeSpan.FromMilliseconds(650);
                    engine.EndSilenceTimeoutAmbiguous = TimeSpan.FromMilliseconds(850);
                }
                catch (NotSupportedException) { }
                catch (ArgumentException) { }

                // Main checks foreground ownership after this handshake.
                // No microphone or audio stream has been opened at this point.
                Wire.Send(new { type = "authorized" });
                var start = Task.Run(() => Wire.ReadLine());
                if (!start.Wait(5000)) { stream.Fail("unavailable"); return; }
                if (start.Result != "start") return;
                Capture(engine, stream, drive);
            }
            catch (Exception error) { stream.Fail(ErrorCode(error)); }
        }

        private static string ErrorCode(Exception error)
        {
            for (Exception current = error; current != null; current = current.InnerException)
            {
                if (current is UnauthorizedAccessException || current is SecurityException ||
                    current.HResult == unchecked((int)0x80070005)) return "microphone";
            }
            return "unavailable";
        }

        private static void Capture(SpeechRecognitionEngine engine, SpeechStream stream, bool drive)
        {
            // SAPI dispatches notifications on worker threads. Serialize them
            // with explicit finish and timeouts, and bound the transcript queue.
            var changes = new BlockingCollection<Action>(128);
            var clock = new Stopwatch();
            void Enqueue(Action change)
            {
                if (!changes.TryAdd(change)) Wire.Exit(1);
            }
            engine.SpeechDetected += (_, e) => Enqueue(() => stream.Detect(clock.ElapsedMilliseconds));
            engine.SpeechHypothesized += (_, e) => Enqueue(() => stream.Text(e.Result.Text, false, clock.ElapsedMilliseconds));
            engine.SpeechRecognized += (_, e) => Enqueue(() => stream.Text(e.Result.Text, true, clock.ElapsedMilliseconds));
            engine.SpeechRecognitionRejected += (_, e) => Enqueue(() => stream.Text("", true, clock.ElapsedMilliseconds));
            engine.RecognizeCompleted += (_, e) => Enqueue(() =>
            {
                // RecognizeAsyncStop may itself set Cancelled, even though
                // SpeechRecognized has delivered the final buffered phrase.
                if (e.Error != null) stream.Fail(ErrorCode(e.Error));
                else stream.Complete();
            });

            try { engine.SetInputToDefaultAudioDevice(); }
            catch { stream.Fail("microphone"); return; }
            clock.Start();
            engine.RecognizeAsync(RecognizeMode.Multiple);
            Wire.Send(new { type = "ready" });

            bool finishing = false;
            _ = Task.Run(() =>
            {
                try
                {
                    if (Wire.ReadLine() == "finish" && !drive)
                    {
                        Enqueue(() =>
                        {
                            finishing = true;
                            stream.Finish(clock.ElapsedMilliseconds);
                            engine.RecognizeAsyncStop();
                        });
                        Wire.ReadLine();
                    }
                }
                finally { Wire.Exit(0); } // cancellation, EOF or invalid command
            });

            long lastTick = 0, lastAudio = 0;
            TimeSpan position = TimeSpan.Zero;
            while (!stream.Ended)
            {
                if (changes.TryTake(out Action change, 125)) change();
                long now = clock.ElapsedMilliseconds;
                if (stream.Ended || now - lastTick < 125) continue;
                lastTick = now;
                double level = 0;
                if (!finishing)
                {
                    // Don't keep Drive alive on synthetic silence if the
                    // underlying audio device has stopped delivering data.
                    TimeSpan next = engine.AudioPosition;
                    if (next != position) { position = next; lastAudio = now; }
                    else if (now - lastAudio >= 4000) { stream.Fail("microphone"); return; }
                    level = Math.Max(0, Math.Min(1, engine.AudioLevel / 100.0));
                }
                stream.Tick(now, level);
            }
        }

        // Optional Windows-only smoke test. No default audio device is used.
        public static void FixtureTest()
        {
            string locale = "";
            try
            {
                var installed = Installed();
                if (installed.Length == 0)
                {
                    Wire.Send(new { status = "skipped", locale, reason = "no-recognizer" });
                    return;
                }
                using var voice = new SpeechSynthesizer();
                var pair = (from engine in installed
                            join speaker in voice.GetInstalledVoices().Where(v => v.Enabled &&
                                v.VoiceInfo.Name.StartsWith("Microsoft ", StringComparison.OrdinalIgnoreCase))
                                on engine.Culture.Name equals speaker.VoiceInfo.Culture.Name
                            let phrase = FixturePhrase(engine.Culture.TwoLetterISOLanguageName)
                            where phrase != null
                            select new { engine, speaker, phrase }).FirstOrDefault();
                if (pair == null)
                {
                    Wire.Send(new { status = "skipped", locale, reason = "no-matching-voice" });
                    return;
                }
                locale = pair.engine.Culture.Name;
                using var wav = new MemoryStream();
                voice.SelectVoice(pair.speaker.VoiceInfo.Name);
                voice.SetOutputToWaveStream(wav);
                voice.Speak(pair.phrase);
                voice.SetOutputToNull();
                wav.Position = 0;
                using var recognizer = new SpeechRecognitionEngine(pair.engine);
                recognizer.LoadGrammar(new DictationGrammar());
                recognizer.SetInputToWaveStream(wav);
                var result = recognizer.Recognize(TimeSpan.FromSeconds(8));
                bool heard = !string.IsNullOrWhiteSpace(result?.Text);
                Wire.Send(new { status = heard ? "passed" : "failed", locale, reason = heard ? "" : "empty" });
            }
            catch (Exception error) { Wire.Send(new { status = "failed", locale, reason = ErrorCode(error) }); }
        }

        private static string FixturePhrase(string language)
        {
            switch (language)
            {
                case "zh": return "今天天气很好";
                case "en": return "The weather is fine today";
                case "ja": return "今日はいい天気です";
                case "ko": return "오늘 날씨가 좋다";
                case "ru": return "Сегодня хорошая погода";
                case "hi": return "आज मौसम अच्छा है";
                case "th": return "วันนี้อากาศดี";
                default: return null;
            }
        }
    }
}
