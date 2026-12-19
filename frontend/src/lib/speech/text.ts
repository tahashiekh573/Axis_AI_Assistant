/**
 * Text helpers for speaking answers aloud (shared by the /api/tts route and the browser).
 */

export type SpeechLang = "en" | "roman-urdu" | "urdu";

/** Common Roman Urdu words. Two or more hits (or a high share) means the text is Roman Urdu. */
const ROMAN_URDU = new Set(
  (
    "aap ap apni apna apne mein main mai mujhe mujh hum hamara tum tumhara yeh ye woh wo hai hain hy ha tha thi thay " +
    "ka ki ke ko se par pe aur ya bhi nahi nahin na kya kyun kyon kaise kese kaisay kahan kab kitna kitne kuch sab " +
    "karna karo kar karein karen kiya kijiye dekh dekhein sakte sakti sakta raha rahi rahe gaya gayi hoga hogi ho " +
    "jab tab agar lekin magar phir abhi kal aaj parson subah shaam sham raat baje waqt din hafta mahina shukriya " +
    "theek thik acha achha bohat bahut zaroor zaroori chahiye chahte wala wali walay liye liya diya dena lena batao bataen " +
    "saath sath kay kai mere meri mera mery tera teri uska unka unki iska inka hamein humein mujy mujhy mjhe nhi nai " +
    "kr kro krdo krna krein kardo kardein karwa dein dijiye bana banao banado bnado rakh rakho rakhdo lagao laga lagado " +
    "bhejo bhej likho likh dedo yahan wahan idhar udhar jaldi baad pehle haan jee"
  ).split(" "),
);

export function detectSpeechLang(text: string): SpeechLang {
  if (/[\u0600-\u06FF]/.test(text)) return "urdu";
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  if (!words.length) return "en";
  const hits = words.filter((w) => ROMAN_URDU.has(w)).length;
  return hits >= 3 || hits / words.length >= 0.2 ? "roman-urdu" : "en";
}

/** Strips Markdown and other things that sound bad when read aloud; cuts at a sentence end near `max`. */
export function cleanForSpeech(text: string, max = 600): string {
  let s = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/[*_~>|#]/g, "")
    .replace(/\[([^\]]+)\]/g, "$1")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\s*\n+\s*/g, ". ")
    .replace(/\.\s*\./g, ".")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (s.length > max) {
    const cut = s.slice(0, max);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "), cut.lastIndexOf("۔"));
    s = end > max * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "") + "…";
  }
  return s;
}
