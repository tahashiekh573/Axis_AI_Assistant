"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  AlertCircle, Bot, Check, Copy, IdCard, ImagePlus, Info, Loader2, MessageSquarePlus, RotateCw, Send, Sparkles, Square, User,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { CardReview, type Extraction } from "@/components/app/card-review";
import { ExecutionTimeline, type ToolPart } from "@/components/app/execution-timeline";
import { Markdown } from "@/components/app/markdown";
import { PlanCard } from "@/components/app/plan-card";
import { EASE } from "@/components/app/motion";
import { ProviderBadge, useMe } from "@/components/app/app-shell";
import { api, ApiError, useApi } from "@/lib/client/api";
import type { Plan } from "@/lib/client/types";
import { cn } from "@/lib/utils";

type AnyPart = UIMessage["parts"][number] & Record<string, unknown>;
type Conversation = { id: string; title: string | null; updated_at: string; message_count: number };

/** Example requests shown in an empty chat. They only fill the input box; nothing is sent automatically. */
const SUGGESTIONS = [
  "Set up a 30 minute sync with Usman Tariq on Wednesday at 11 AM and remind me 15 minutes before",
  "What do our company documents say about meetings with external clients?",
  "From now on, keep my internal meetings to 30 minutes",
  "Draft an email to Ahmed Khan thanking him for his time",
];

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error("Could not copy to the clipboard.");
        }
      }}
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      aria-label="Copy response"
    >
      {done ? <Check className="size-3" aria-hidden /> : <Copy className="size-3" aria-hidden />}
      {done ? "Copied" : "Copy"}
    </button>
  );
}

function MessageView({ m, fromHistory }: { m: UIMessage; fromHistory: boolean }) {
  const reduce = useReducedMotion();
  const isUser = m.role === "user";
  const parts = m.parts as AnyPart[];
  const tools = parts.filter((p) => String(p.type).startsWith("tool-")) as unknown as ToolPart[];
  const text = parts.filter((p) => p.type === "text").map((p) => String(p.text ?? "")).join("\n").trim();
  return (
    <motion.div
      initial={reduce || fromHistory ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, ease: EASE }}
      className={cn("flex gap-3", isUser && "flex-row-reverse")}
      data-testid={`message-${m.role}`}
    >
      <div
        className={cn(
          "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full",
          isUser ? "bg-primary text-primary-foreground" : "bg-brand text-white shadow-soft",
        )}
        aria-hidden
      >
        {isUser ? <User className="size-4" /> : <Sparkles className="size-4" />}
      </div>
      <div className={cn("flex min-w-0 max-w-[88%] flex-col gap-2", isUser && "items-end")}>
        {!isUser && <ExecutionTimeline parts={tools} />}
        {parts.map((p, i) => {
          if (p.type === "text" && p.text)
            return isUser ? (
              <div key={i} className="whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-primary px-4 py-2.5 text-sm text-primary-foreground shadow-soft">
                {String(p.text)}
              </div>
            ) : (
              <div key={i} className="rounded-2xl rounded-tl-sm border bg-card px-4 py-3 shadow-soft">
                <Markdown text={String(p.text)} />
              </div>
            );
          if (p.type === "data-plan") return <PlanCard key={`${i}-${(p.data as Plan).id}`} initial={p.data as Plan} refreshOnMount={fromHistory} />;
          if (p.type === "data-card-ref")
            return (
              <span key={i} className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs text-muted-foreground">
                <IdCard className="size-3.5" aria-hidden /> Business card attached
              </span>
            );
          if (p.type === "data-notice") {
            const d = p.data as { level: string; message: string };
            const err = d.level === "error";
            return (
              <div
                key={i}
                role={err ? "alert" : "status"}
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
                  err ? "border-destructive/30 bg-destructive/5 text-destructive" : "border-warning/40 bg-warning/10",
                )}
              >
                {err ? <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> : <Info className="mt-0.5 size-4 shrink-0" aria-hidden />}
                {d.message}
              </div>
            );
          }
          return null;
        })}
        {!isUser && (
          <div className="flex flex-wrap items-center gap-2">
            {text && <CopyButton text={text} />}
            {parts.map((p, i) => {
              if (p.type !== "data-usage") return null;
              const d = p.data as { provider: string; model: string; inputTokens: number | null; outputTokens: number | null; modelCalls: number; fallbackNote?: string | null };
              return (
                <span key={i} className="text-[11px] text-muted-foreground" data-testid="usage">
                  {d.provider}/{d.model} · {d.modelCalls} model call{d.modelCalls === 1 ? "" : "s"} · tokens in {d.inputTokens ?? "?"} / out {d.outputTokens ?? "?"}
                  {d.fallbackNote ? ` · ${d.fallbackNote}` : ""}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </motion.div>
  );
}

/** Status line driven by the real request state of useChat (never a timer). */
function Working({ status, last }: { status: string; last: UIMessage | undefined }) {
  if (status !== "submitted" && status !== "streaming") return null;
  const parts = (last?.role === "assistant" ? last.parts : []) as AnyPart[];
  const hasText = parts.some((p) => p.type === "text" && p.text);
  if (status === "streaming" && hasText) return null;
  const running = parts.filter((p) => String(p.type).startsWith("tool-") && (p.state === "input-streaming" || p.state === "input-available")).length;
  const label = status === "submitted" ? "Sending your request…" : running ? `Running ${running} tool call${running === 1 ? "" : "s"}…` : "Assistant is responding…";
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex items-center gap-3 pl-11 text-sm text-muted-foreground" role="status" data-testid="working">
      <span className="flex gap-1" aria-hidden>
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="size-1.5 rounded-full bg-primary"
            animate={{ opacity: [0.25, 1, 0.25] }}
            transition={{ duration: 1.1, repeat: Infinity, delay: i * 0.15 }}
          />
        ))}
      </span>
      {label}
    </motion.div>
  );
}

function ConversationList({ activeId, refreshKey }: { activeId: string; refreshKey: number }) {
  const router = useRouter();
  const { data, loading, reload } = useApi<{ conversations: Conversation[] }>("conversations");
  useEffect(() => {
    if (refreshKey > 0) reload();
  }, [refreshKey, reload]);
  return (
    <aside className="hidden w-64 shrink-0 flex-col border-r bg-sidebar/50 lg:flex" aria-label="Conversations">
      <div className="p-3">
        <Button variant="outline" className="w-full justify-start" onClick={() => router.push(`/assistant?c=${crypto.randomUUID()}`)}>
          <MessageSquarePlus className="size-4" aria-hidden /> New conversation
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Recent</p>
        {loading && <p className="px-2 py-2 text-xs text-muted-foreground">Loading…</p>}
        {!loading && !data?.conversations.length && <p className="px-2 py-2 text-xs text-muted-foreground">No conversations yet.</p>}
        <ul className="space-y-0.5">
          {(data?.conversations ?? []).slice(0, 40).map((c) => (
            <li key={c.id}>
              <Link
                href={`/assistant?c=${c.id}`}
                aria-current={c.id === activeId ? "page" : undefined}
                className={cn(
                  "block truncate rounded-md px-2 py-1.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  c.id === activeId ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {c.title || "Untitled conversation"}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

export function AssistantChat({ conversationId, initialMessages, title }: { conversationId: string; initialMessages: UIMessage[]; title: string | null }) {
  const me = useMe();
  const router = useRouter();
  const [input, setInput] = useState("");
  const [card, setCard] = useState<Extraction | null>(null);
  const [attached, setAttached] = useState<Extraction | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [historyIds] = useState(() => new Set(initialMessages.map((m) => m.id)));

  const { messages, sendMessage, status, stop, error, clearError } = useChat({
    id: conversationId,
    messages: initialMessages,
    transport: new DefaultChatTransport({
      api: "/api/chat",
      prepareSendMessagesRequest: ({ id, messages, body }) => ({
        body: { id, message: messages[messages.length - 1], extractionIds: (body as { extractionIds?: string[] } | undefined)?.extractionIds ?? [] },
      }),
    }),
    onError: (e) => toast.error(e.message || "The assistant request failed."),
  });

  const busy = status === "submitted" || status === "streaming";
  const last = messages[messages.length - 1];
  const lastUserText = [...messages].reverse().find((m) => m.role === "user")?.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");
  // Offer a retry only when the last turn produced no answer because of a provider/network error.
  const lastFailed =
    !busy &&
    (!!error ||
      (last?.role === "assistant" &&
        (last.parts as AnyPart[]).some((p) => p.type === "data-notice" && (p.data as { level?: string })?.level === "error") &&
        !(last.parts as AnyPart[]).some((p) => p.type === "text" && p.text)));

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages, card, status]);

  useEffect(() => {
    // Put the conversation id in the URL after the first message so reloads keep the chat.
    if (messages.length && !window.location.search.includes(conversationId)) {
      window.history.replaceState(null, "", `/assistant?c=${conversationId}`);
    }
  }, [messages.length, conversationId]);

  async function submit(text: string) {
    if (!text || busy) return;
    const extractionIds = attached ? [attached.id] : [];
    setInput("");
    setAttached(null);
    setCard(null);
    clearError();
    await sendMessage({ text }, { body: { extractionIds } });
  }

  async function upload(file: File) {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      setCard(await api<Extraction>("/api/vision/card", { body: fd }));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <div className="flex h-full">
      <ConversationList activeId={conversationId} refreshKey={status === "ready" ? messages.length : 0} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-4 py-2.5">
          <h1 className="truncate text-sm font-medium">{title ?? "New conversation"}</h1>
          <Button variant="outline" size="sm" className="ml-auto lg:hidden" onClick={() => router.push(`/assistant?c=${crypto.randomUUID()}`)}>
            <MessageSquarePlus className="size-4" aria-hidden /> New chat
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6" aria-live="polite">
          <div className="mx-auto flex max-w-3xl flex-col gap-6">
            {!me.ai.live && (
              <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm" role="status">
                <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span>
                  Mock mode: no AI provider is active, so the assistant cannot understand requests. Pages for contacts, calendar, memory and
                  knowledge work without AI. See the README to configure Gemini.
                </span>
              </div>
            )}
            {messages.length === 0 && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="py-8 text-center">
                <div className="bg-brand mx-auto mb-4 flex size-12 items-center justify-center rounded-2xl text-white shadow-soft">
                  <Bot className="size-6" aria-hidden />
                </div>
                <h2 className="text-lg font-semibold">How can I help today?</h2>
                <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
                  I can find contacts, check your calendar, draft emails, set reminders and answer from your company documents. Meetings are only
                  booked after you approve them.
                </p>
                <div className="mx-auto mt-6 grid max-w-2xl gap-2 sm:grid-cols-2">
                  {SUGGESTIONS.map((s, i) => (
                    <motion.button
                      key={s}
                      type="button"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: 0.05 * i }}
                      onClick={() => {
                        setInput(s);
                        inputRef.current?.focus();
                      }}
                      className="rounded-xl border bg-card p-3 text-left text-sm text-muted-foreground shadow-soft outline-none transition-colors hover:border-primary/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {s}
                    </motion.button>
                  ))}
                </div>
              </motion.div>
            )}
            <AnimatePresence initial={false}>
              {messages.map((m) => (
                <MessageView key={m.id} m={m} fromHistory={historyIds.has(m.id)} />
              ))}
            </AnimatePresence>
            <Working status={status} last={last} />
            {error && (
              <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
                {error.message}
              </div>
            )}
            {lastFailed && lastUserText && (
              <div>
                <Button variant="outline" size="sm" onClick={() => void submit(lastUserText)}>
                  <RotateCw className="size-3.5" aria-hidden /> Send the last message again
                </Button>
              </div>
            )}
            <AnimatePresence>
              {card && (
                <motion.div key="card" initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.98 }}>
                  <CardReview initial={card} onDismiss={() => setCard(null)} onAttach={(e) => { setAttached(e); setCard(null); }} />
                </motion.div>
              )}
            </AnimatePresence>
            <div ref={bottomRef} />
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit(input.trim());
          }}
          className="border-t bg-background/80 p-3 backdrop-blur"
        >
          <div className="mx-auto max-w-3xl space-y-2">
            <AnimatePresence>
              {attached && (
                <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="flex items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2.5 py-1 font-medium">
                    <IdCard className="size-3.5" aria-hidden /> Card: {attached.fields.full_name?.value ?? "unnamed"}
                  </span>
                  <button type="button" className="rounded text-muted-foreground underline outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setAttached(null)}>
                    remove
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
            <div className="flex items-end gap-2 rounded-2xl border bg-card p-2 shadow-soft focus-within:ring-2 focus-within:ring-ring/40">
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
                data-testid="card-upload"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Upload business card image"
                title={me.ai.live ? "Upload a business card (PNG, JPEG or WebP, max 5 MB)" : "Needs a live AI provider"}
                disabled={uploading || !me.ai.live}
                onClick={() => fileRef.current?.click()}
              >
                {uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
              </Button>
              <Textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void submit(input.trim());
                  }
                }}
                placeholder={attached ? "What should I do with this contact?" : "Message the assistant…"}
                rows={1}
                className="max-h-40 min-h-10 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
                aria-label="Message"
                maxLength={4000}
              />
              {busy ? (
                <Button type="button" variant="outline" size="icon" aria-label="Stop" onClick={() => stop()}>
                  <Square className="size-4" />
                </Button>
              ) : (
                <Button type="submit" size="icon" aria-label="Send" disabled={!input.trim()}>
                  <Send className="size-4" />
                </Button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <ProviderBadge ai={me.ai} />
              <span>Enter to send · Shift+Enter for a new line · uploads are treated as untrusted data</span>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
