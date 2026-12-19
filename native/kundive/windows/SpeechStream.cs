using System;
using System.Collections.Generic;
using System.Linq;

namespace KunDive
{
    // SAPI emits one or more complete phrases per microphone session. Drive
    // needs a fresh segment for each. Single dictation keeps one editable draft.
    internal sealed class SpeechStream
    {
        private readonly bool drive;
        private readonly bool joinWithoutSpaces;
        private readonly Action<object> emit;
        private string committed = "";
        private string preview = "";
        private int segment;
        private bool speaking;
        private long lastSpeech;
        private long? finishing;

        public bool Ended { get; private set; }

        public SpeechStream(bool drive, string locale, Action<object> emit)
        {
            this.drive = drive;
            string language = Language(locale);
            joinWithoutSpaces = language == "zh" || language == "ja" || language == "th";
            this.emit = emit;
        }

        private static string Language(string locale) => locale.Split('-')[0].ToLowerInvariant();

        public static string PreferredLocale(string language)
        {
            string tag = language.Replace('_', '-');
            if (tag.Contains("-")) return tag;
            switch (Language(tag))
            {
                case "zh": return "zh-CN";
                case "en": return "en-US";
                case "ja": return "ja-JP";
                case "ko": return "ko-KR";
                case "ru": return "ru-RU";
                case "hi": return "hi-IN";
                case "th": return "th-TH";
                default: return tag;
            }
        }

        public static string Match(string preferred, string[] available) =>
            available.FirstOrDefault(tag => string.Equals(tag, preferred, StringComparison.OrdinalIgnoreCase)) ??
            available.FirstOrDefault(tag => Language(tag) == Language(preferred));

        public void Fail(string code)
        {
            if (Ended) return;
            Ended = true;
            emit(new { type = "error", code });
        }

        public void Detect(long now)
        {
            if (Ended) return;
            // Recognition callbacks carry no phrase identifier. A second
            // unresolved start makes the next result unsafe to associate.
            if (speaking) { Fail("failed"); return; }
            speaking = true;
            lastSpeech = now;
            segment++;
            if (drive) emit(new { type = "speaking", segment });
        }

        public void Text(string value, bool final, long now)
        {
            if (Ended) return;
            if (!speaking)
            {
                // SAPI may issue an empty rejection as it releases the input.
                if (!string.IsNullOrWhiteSpace(value)) Fail("failed");
                return;
            }

            string text = (value ?? "").Trim();
            if (!drive && committed.Length != 0 && text.Length != 0)
                text = committed + (joinWithoutSpaces ? "" : " ") + text;
            if (text.Length > 4000) { Fail("too-long"); return; }

            if (final)
            {
                speaking = false;
                lastSpeech = now;
                if (drive)
                {
                    preview = "";
                    emit(new { type = "segment", segment, text });
                    return;
                }
                // Never dispatch the successful prefix of a rejected correction.
                if (text.Length == 0) { Fail("empty"); return; }
                committed = text;
            }
            if (text.Length == 0 || text == preview) return;
            preview = text;
            if (drive) emit(new { type = "partial", segment, text });
            else emit(new { type = "partial", text });
        }

        public void Finish(long now)
        {
            if (drive || finishing.HasValue || Ended) return;
            finishing = now;
        }

        public void Complete()
        {
            if (Ended) return;
            // RecognizeAsyncStop drains buffered input. SpeechRecognized
            // already delivered the last phrase before RecognizeCompleted.
            if (!finishing.HasValue || speaking) { Fail("failed"); return; }
            if (committed.Length == 0) { Fail("empty"); return; }
            Ended = true;
            emit(new { type = "final", text = committed });
        }

        public void Tick(long now, double level)
        {
            if (Ended) return;
            if (finishing.HasValue)
            {
                if (now - finishing.Value >= 6000) Fail("failed");
                return;
            }
            if (drive && (now >= 300000 || now - lastSpeech >= 90000)) Fail("timeout");
            else if (drive ? speaking && now - lastSpeech >= 45000 : now >= 55000) Fail("too-long");
            else emit(new { type = "level", level });
        }

        public static void SelfTest()
        {
            var output = new List<object>();
            void Check(bool condition)
            {
                if (!condition) throw new InvalidOperationException("Speech self-test failed");
            }
            void Expect(params object[] expected)
            {
                Check(output.SequenceEqual(expected));
                output.Clear();
            }
            string[] available = { "zh-TW", "zh-CN", "en-GB" };
            Check(Match(PreferredLocale("zh"), available) == "zh-CN");
            Check(Match(PreferredLocale("zh_TW"), available) == "zh-TW");
            Check(Match(PreferredLocale("en"), available) == "en-GB");
            Check(Match(PreferredLocale("ru"), available) == null);

            var drive = new SpeechStream(true, "zh-CN", output.Add);
            drive.Detect(0);
            drive.Text("标", false, 100);
            drive.Text("标", false, 200);
            drive.Text("标题", true, 500);
            drive.Detect(650);
            drive.Text("", true, 900);
            drive.Tick(1000, 0.0);
            drive.Tick(90900, 0.0);
            drive.Text("迟到", true, 92000);
            Expect(new { type = "speaking", segment = 1 }, new { type = "partial", segment = 1, text = "标" },
                   new { type = "segment", segment = 1, text = "标题" }, new { type = "speaking", segment = 2 },
                   new { type = "segment", segment = 2, text = "" }, new { type = "level", level = 0.0 },
                   new { type = "error", code = "timeout" });

            var overlap = new SpeechStream(true, "en-US", output.Add);
            overlap.Detect(0);
            overlap.Detect(5);
            overlap.Text("old", true, 10);
            Expect(new { type = "speaking", segment = 1 }, new { type = "error", code = "failed" });

            var one = new SpeechStream(false, "zh-CN", output.Add);
            one.Detect(0);
            one.Text("标题", true, 500);
            one.Detect(600);
            one.Text("改成日", false, 650);
            one.Finish(700);
            one.Text("改成周报", true, 750);
            one.Complete();
            one.Complete();
            Expect(new { type = "partial", text = "标题" }, new { type = "partial", text = "标题改成日" },
                   new { type = "partial", text = "标题改成周报" }, new { type = "final", text = "标题改成周报" });

            var longInput = new SpeechStream(false, "en-US", output.Add);
            longInput.Detect(0);
            longInput.Text(new string('a', 4001), true, 100);
            Expect(new { type = "error", code = "too-long" });

            var empty = new SpeechStream(false, "en-US", output.Add);
            empty.Finish(100);
            empty.Complete();
            Expect(new { type = "error", code = "empty" });
        }
    }
}
