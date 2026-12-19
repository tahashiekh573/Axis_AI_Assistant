"use client";
/**
 * Speaks text in the browser: a natural Gemini voice via /api/tts first, and the browser's own
 * speech synthesis (best available English / Urdu / Hindi voice) when that is unavailable.
 * Only one utterance plays at a time.
 */
import { cleanForSpeech, detectSpeechLang, type SpeechLang } from "@/lib/speech/text";

type Handlers = { onPreparing?: () => void; onStart?: () => void; onEnd?: () => void };

let audio: HTMLAudioElement | null = null;
let audioUrl: string | null = null;
let pending: AbortController | null = null;
let generation = 0;
let currentEnd: (() => void) | null = null;

export function speechSupported(): boolean {
  return typeof window !== "undefined" && (typeof Audio !== "undefined" || "speechSynthesis" in window);
}

export function stopSpeaking() {
  generation++;
  pending?.abort();
  pending = null;
  if (audio) {
    audio.pause();
    audio.src = "";
    audio = null;
  }
  if (audioUrl) {
    URL.revokeObjectURL(audioUrl);
    audioUrl = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  const end = currentEnd;
  currentEnd = null;
  end?.();
}

const LANG_PREFS: Record<SpeechLang, string[]> = {
  en: ["en-GB", "en-US", "en-IN", "en"],
  // Roman Urdu is Latin text: a South Asian voice pronounces it far better than a US/UK one.
  "roman-urdu": ["ur-PK", "ur-IN", "hi-IN", "en-IN", "en-GB", "en"],
  urdu: ["ur-PK", "ur-IN", "ur", "hi-IN"],
};

function voiceScore(v: SpeechSynthesisVoice): number {
  const n = v.name.toLowerCase();
  if (n.includes("natural") || n.includes("neural") || n.includes("online")) return 3;
  if (n.includes("google")) return 2;
  return v.localService ? 0 : 1;
}

async function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis;
  const now = synth.getVoices();
  if (now.length) return now;
  return new Promise((resolve) => {
    const done = () => resolve(synth.getVoices());
    synth.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
}

async function browserSpeak(text: string, lang: SpeechLang, myGen: number, h: Handlers) {
  if (!("speechSynthesis" in window)) return h.onEnd?.();
  const voices = await loadVoices();
  if (myGen !== generation) return;
  let voice: SpeechSynthesisVoice | undefined;
  for (const pref of LANG_PREFS[lang]) {
    const matches = voices.filter((v) => v.lang.toLowerCase().startsWith(pref.toLowerCase()));
    if (matches.length) {
      voice = matches.sort((a, b) => voiceScore(b) - voiceScore(a))[0];
      break;
    }
  }
  const u = new SpeechSynthesisUtterance(text);
  if (voice) {
    u.voice = voice;
    u.lang = voice.lang;
  }
  u.rate = 1;
  u.pitch = 1.05;
  u.onstart = () => h.onStart?.();
  u.onend = u.onerror = () => {
    if (myGen === generation) {
      currentEnd = null;
      h.onEnd?.();
    }
  };
  window.speechSynthesis.speak(u);
}

/** Speaks `text`. Resolves when playback has started (or failed). */
export async function speak(rawText: string, h: Handlers = {}) {
  stopSpeaking();
  const text = cleanForSpeech(rawText);
  if (!text) return;
  const myGen = generation;
  currentEnd = h.onEnd ?? null;
  const lang = detectSpeechLang(text);
  h.onPreparing?.();
  const ctrl = new AbortController();
  pending = ctrl;
  try {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      credentials: "same-origin",
      signal: ctrl.signal,
    });
    if (myGen !== generation) return;
    if (!res.ok) throw new Error(`tts ${res.status}`);
    const blob = await res.blob();
    if (myGen !== generation) return;
    audioUrl = URL.createObjectURL(blob);
    audio = new Audio(audioUrl);
    audio.onended = audio.onerror = () => {
      if (myGen === generation) stopSpeaking();
    };
    await audio.play();
    pending = null;
    h.onStart?.();
  } catch {
    if (myGen !== generation) return; // stopped by the user
    pending = null;
    // Natural voice unavailable (quota, offline, autoplay blocked): use the browser's voice.
    await browserSpeak(text, lang, myGen, h);
  }
}
