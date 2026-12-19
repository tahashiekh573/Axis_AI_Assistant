import { describe, expect, it } from "vitest";
import { cleanForSpeech, detectSpeechLang } from "./text";
import { pcmToWav, toWav } from "./wav";

describe("detectSpeechLang", () => {
  it("recognises English, Roman Urdu and Urdu script", () => {
    expect(detectSpeechLang("You can see your meetings on the Calendar page.")).toBe("en");
    expect(detectSpeechLang("Aap apni meetings Calendar page par dekh sakte hain.")).toBe("roman-urdu");
    expect(detectSpeechLang("kal 3 baje meeting rakh do")).toBe("roman-urdu");
    expect(detectSpeechLang("husnain kay saath purpose interview")).toBe("roman-urdu");
    expect(detectSpeechLang("mere meeting schedule kr do kal 8pm ki")).toBe("roman-urdu");
    expect(detectSpeechLang("آپ اپنی میٹنگز کیلنڈر پر دیکھ سکتے ہیں")).toBe("urdu");
  });
  it("does not mistake English with one common word for Roman Urdu", () => {
    expect(detectSpeechLang("The main dashboard shows your upcoming meetings and tasks.")).toBe("en");
  });
});

describe("cleanForSpeech", () => {
  it("removes Markdown, links and emoji", () => {
    expect(cleanForSpeech("**Hello** 👋 see [docs](https://x.y) and `code`\n- one\n- two")).toBe("Hello see docs and code. one. two");
  });
  it("cuts long text at a sentence end", () => {
    const s = cleanForSpeech("First sentence here. ".repeat(60), 100);
    expect(s.length).toBeLessThanOrEqual(101);
    expect(s.endsWith(".")).toBe(true);
  });
});

describe("wav", () => {
  it("wraps PCM in a valid header and leaves WAV untouched", () => {
    const wav = pcmToWav(Buffer.alloc(48_000), 24_000);
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(24_000);
    expect(wav.readUInt32LE(40)).toBe(48_000);
    expect(toWav(wav, "audio/wav")).toBe(wav);
    expect(toWav(Buffer.alloc(10), "audio/L16;codec=pcm;rate=16000").readUInt32LE(24)).toBe(16_000);
  });
});
