"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { AnimatePresence, motion } from "framer-motion";
import { Bot, Loader2, RotateCcw, Send, Sparkles, Square, Volume2, VolumeX, X } from "lucide-react";
import { Markdown } from "@/components/app/markdown";
import { speak, stopSpeaking } from "@/lib/client/speech";
import { cn } from "@/lib/utils";

const SUGGESTIONS = [
  "What can this app do?",
  "How do plan approvals work?",
  "Why did I get a quota or timeout error?",
  "What is on this page?",
];

type Part = { type: string; text?: string };

function textOf(parts: Part[]) {
  return parts
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("");
}

/** Floating guide robot (bottom-right). Knows the app; answers offline from a built-in guide if the AI is unavailable. */
export function HelpBot({ firstName }: { firstName: string }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Voice: answers are read aloud (natural Gemini voice, browser voice as fallback). On by default; the choice is remembered.
  const [voiceOn, setVoiceOn] = useState(true);
  const voiceRef = useRef(true);
  const [speech, setSpeech] = useState<{ id: string; phase: "preparing" | "playing" } | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem("axis.helper.voice") !== "off";
    voiceRef.current = saved;
    setVoiceOn(saved); // eslint-disable-line react-hooks/set-state-in-effect -- restore the saved choice after hydration
    return () => stopSpeaking();
  }, []);

  function play(id: string, text: string) {
    void speak(text, {
      onPreparing: () => setSpeech({ id, phase: "preparing" }),
      onStart: () => setSpeech({ id, phase: "playing" }),
      onEnd: () => setSpeech((cur) => (cur?.id === id ? null : cur)),
    });
  }

  function toggleVoice() {
    const next = !voiceOn;
    voiceRef.current = next;
    setVoiceOn(next);
    localStorage.setItem("axis.helper.voice", next ? "on" : "off");
    if (!next) stopSpeaking();
  }

  function close() {
    stopSpeaking();
    setOpen(false);
  }

  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api: "/api/help",
        prepareSendMessagesRequest: ({ messages, body }) => ({
          body: {
            pathname: (body as { pathname?: string } | undefined)?.pathname ?? "/",
            messages: messages.slice(-8).map((m) => ({ id: m.id, role: m.role, parts: m.parts.filter((p) => p.type === "text") })),
          },
        }),
      }),
  );
  const { messages, sendMessage, status, error, setMessages, stop } = useChat({
    id: "axis-helper",
    transport,
    onFinish: ({ message, isAbort, isError }) => {
      if (isAbort || isError || !voiceRef.current) return;
      const text = textOf(message.parts as Part[]);
      if (text) play(message.id, text);
    },
  });
  const busy = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (open) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages, open, status]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        stopSpeaking();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function ask(text: string) {
    const t = text.trim();
    if (!t || busy) return;
    stopSpeaking();
    setInput("");
    void sendMessage({ text: t }, { body: { pathname } });
  }

  // On the assistant page the chat composer sits at the bottom right: float above it there.
  const lifted = pathname.startsWith("/assistant");

  return (
    <div className={cn("fixed right-5 z-50 flex flex-col items-end gap-3 print:hidden", lifted ? "bottom-28" : "bottom-5")}>
      <AnimatePresence>
        {open && (
          <motion.section
            key="panel"
            role="dialog"
            aria-label="Axis Helper"
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.96 }}
            transition={{ duration: 0.18 }}
            style={{ transformOrigin: "bottom right" }}
            className="flex h-[min(560px,calc(100dvh-9rem))] w-[min(380px,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl"
          >
            <header className="flex items-center gap-3 border-b bg-gradient-to-r from-primary/15 to-transparent px-4 py-3">
              <span className="flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground">
                <Bot className="size-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold leading-tight">Axis Helper</p>
                <p className="text-xs text-muted-foreground">Ask me anything about this app</p>
              </div>
              <button
                type="button"
                onClick={toggleVoice}
                className={cn(
                  "rounded-md p-1.5 hover:bg-accent",
                  voiceOn ? "text-primary" : "text-muted-foreground hover:text-foreground",
                )}
                aria-label={voiceOn ? "Turn voice off" : "Turn voice on"}
                aria-pressed={voiceOn}
                title={voiceOn ? "Voice on: answers are read aloud" : "Voice off"}
              >
                {voiceOn ? <Volume2 className="size-4" aria-hidden /> : <VolumeX className="size-4" aria-hidden />}
              </button>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    stopSpeaking();
                    stop();
                    setMessages([]);
                  }}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label="Start over"
                  title="Start over"
                >
                  <RotateCcw className="size-4" aria-hidden />
                </button>
              )}
              <button
                type="button"
                onClick={close}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                aria-label="Close helper"
              >
                <X className="size-4" aria-hidden />
              </button>
            </header>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 text-sm" aria-live="polite">
              {messages.length === 0 && (
                <div className="space-y-3">
                  <div className="rounded-xl bg-muted px-3 py-2.5">
                    Hi {firstName}! 👋 I&apos;m the Axis Helper. I know every page and feature of this app. Ask me how something works, or why
                    an error appeared.
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {SUGGESTIONS.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => ask(s)}
                        className="rounded-full border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {messages.map((m) => {
                const text = textOf(m.parts as Part[]);
                if (!text) return null;
                return m.role === "user" ? (
                  <div key={m.id} className="ml-8 rounded-xl bg-primary px-3 py-2 text-primary-foreground">
                    {text}
                  </div>
                ) : (
                  <div key={m.id} className="mr-4 rounded-xl bg-muted px-3 py-2.5 [&_p]:my-1">
                    <Markdown text={text} />
                    {!(busy && m.id === messages[messages.length - 1]?.id) && (
                      <button
                        type="button"
                        onClick={() => (speech?.id === m.id ? stopSpeaking() : play(m.id, text))}
                        className="mt-1.5 inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                        aria-label={speech?.id === m.id ? "Stop reading" : "Read this answer aloud"}
                      >
                        {speech?.id === m.id ? (
                          speech.phase === "preparing" ? (
                            <>
                              <Loader2 className="size-3.5 animate-spin" aria-hidden /> Preparing voice…
                            </>
                          ) : (
                            <>
                              <Square className="size-3 fill-current" aria-hidden /> Stop
                            </>
                          )
                        ) : (
                          <>
                            <Volume2 className="size-3.5" aria-hidden /> Listen
                          </>
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
              {status === "submitted" && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden /> Thinking…
                </div>
              )}
              {error && !busy && (
                <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                  {error.message || "Something went wrong."} Try again in a moment.
                </div>
              )}
              <div ref={bottomRef} />
            </div>

            <form
              className="flex items-end gap-2 border-t p-3"
              onSubmit={(e) => {
                e.preventDefault();
                ask(input);
              }}
            >
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    ask(input);
                  }
                }}
                rows={1}
                maxLength={1000}
                placeholder="Ask about the app…"
                aria-label="Ask the helper"
                className="max-h-28 min-h-10 flex-1 resize-none rounded-lg border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <button
                type="submit"
                disabled={busy || !input.trim()}
                className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity disabled:opacity-40"
                aria-label="Send"
              >
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Send className="size-4" aria-hidden />}
              </button>
            </form>
          </motion.section>
        )}
      </AnimatePresence>

      <motion.button
        type="button"
        onClick={() => (open ? close() : setOpen(true))}
        aria-label={open ? "Close Axis Helper" : "Open Axis Helper"}
        aria-expanded={open}
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.94 }}
        className="relative flex size-14 items-center justify-center rounded-full bg-gradient-to-br from-primary to-violet-500 text-primary-foreground shadow-lg outline-none focus-visible:ring-4 focus-visible:ring-ring/50"
      >
        {!open && !speech && <span className="absolute inset-0 animate-ping rounded-full bg-primary/30 motion-reduce:hidden" aria-hidden />}
        {speech?.phase === "playing" && (
          <span className="absolute -top-1 left-1/2 flex h-3 -translate-x-1/2 items-end gap-0.5" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <motion.span
                key={i}
                className="w-0.5 rounded-full bg-emerald-300"
                animate={{ height: [3, 12, 5, 10, 3] }}
                transition={{ repeat: Infinity, duration: 0.9, delay: i * 0.12, ease: "easeInOut" }}
              />
            ))}
          </span>
        )}
        <AnimatePresence mode="wait" initial={false}>
          {open ? (
            <motion.span key="x" initial={{ rotate: -90, opacity: 0 }} animate={{ rotate: 0, opacity: 1 }} exit={{ rotate: 90, opacity: 0 }}>
              <X className="size-6" aria-hidden />
            </motion.span>
          ) : (
            <motion.span
              key="bot"
              initial={{ scale: 0.6, opacity: 0 }}
              animate={{ scale: 1, opacity: 1, y: [0, -3, 0] }}
              transition={{ y: { repeat: Infinity, duration: 2.4, ease: "easeInOut" } }}
              exit={{ scale: 0.6, opacity: 0 }}
              className="relative"
            >
              <Bot className="size-7" aria-hidden />
              <Sparkles className="absolute -right-2 -top-2 size-3.5 text-amber-200" aria-hidden />
            </motion.span>
          )}
        </AnimatePresence>
      </motion.button>
    </div>
  );
}
