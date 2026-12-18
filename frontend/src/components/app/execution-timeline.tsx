"use client";

/**
 * Execution timeline for one assistant turn. Each row is a REAL tool call streamed by the server
 * (AI SDK tool parts) with its actual state: preparing → running → completed / failed. Summaries
 * are computed from the tool's actual output. Nothing here is simulated and no model reasoning is
 * shown; execution after approval is shown by the plan card from stored step statuses.
 */
import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpen, Brain, CalendarSearch, CheckCircle2, CircleAlert, FilePenLine, ListChecks, Loader2, Mail, RefreshCw, UserPlus, UserSearch,
  XCircle, type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type ToolPart = { type: string; state?: string; input?: unknown; output?: unknown; toolCallId?: string };

const TOOLS: Record<string, { label: string; icon: LucideIcon }> = {
  search_contacts: { label: "Searching contacts", icon: UserSearch },
  check_calendar_availability: { label: "Checking calendar availability", icon: CalendarSearch },
  search_knowledge_base: { label: "Retrieving knowledge", icon: BookOpen },
  get_preferences: { label: "Reading saved preferences", icon: Brain },
  save_preference: { label: "Saving a preference", icon: Brain },
  delete_preference: { label: "Removing a preference", icon: Brain },
  create_contact: { label: "Proposing: save contact", icon: UserPlus },
  create_meeting: { label: "Proposing: schedule meeting", icon: CalendarSearch },
  update_meeting: { label: "Proposing: update meeting", icon: CalendarSearch },
  create_task: { label: "Proposing: create task", icon: ListChecks },
  create_reminder: { label: "Proposing: set reminder", icon: ListChecks },
  draft_email: { label: "Proposing: draft email", icon: Mail },
  revise_planned_action: { label: "Revising the proposed plan", icon: FilePenLine },
  cancel_planned_action: { label: "Cancelling a pending plan", icon: XCircle },
};

type Out = Record<string, unknown> & { ok?: boolean; error?: { code?: string; message?: string } };

export function toolStatus(p: ToolPart): "preparing" | "running" | "completed" | "failed" {
  const out = p.output as Out | undefined;
  if (p.state === "output-error" || out?.ok === false) return "failed";
  if (p.state === "output-available") return "completed";
  if (p.state === "input-available") return "running";
  return "preparing";
}

/** One-line summary of what the tool actually returned. */
export function toolSummary(name: string, p: ToolPart): string | null {
  const out = p.output as Out | undefined;
  if (!out) return null;
  if (out.ok === false) return `${out.error?.code ?? "ERROR"}: ${out.error?.message ?? "the tool failed"}`;
  const len = (k: string) => (Array.isArray(out[k]) ? (out[k] as unknown[]).length : 0);
  switch (name) {
    case "search_contacts":
      return `${len("matches")} match${len("matches") === 1 ? "" : "es"}${out.ambiguous ? " · ambiguous, needs your choice" : ""}`;
    case "check_calendar_availability":
      return `${String(out.date ?? "")}: ${len("busy")} busy · ${len("free_slots")} free slot${len("free_slots") === 1 ? "" : "s"}`;
    case "search_knowledge_base":
      return `${len("results")} cited excerpt${len("results") === 1 ? "" : "s"}`;
    case "get_preferences":
      return `${len("preferences")} preference${len("preferences") === 1 ? "" : "s"}`;
    case "save_preference":
    case "delete_preference":
      return typeof out.message === "string" ? out.message : null;
    default:
      if (typeof out.step_ref === "string")
        return `${out.deduplicated ? "Already staged as" : "Staged as"} ${out.step_ref}${out.requires_approval ? " · needs your approval" : " · runs when the turn ends"}`;
      if (typeof out.plan === "object" && out.plan) {
        const pl = out.plan as { version?: number; status?: string };
        return `Plan v${pl.version ?? "?"} · ${String(pl.status ?? "").replace(/_/g, " ").toLowerCase()}`;
      }
      return null;
  }
}

const STATUS = {
  preparing: { text: "Preparing", cls: "text-muted-foreground", Icon: Loader2, spin: true },
  running: { text: "Running", cls: "text-info", Icon: Loader2, spin: true },
  completed: { text: "Completed", cls: "text-success", Icon: CheckCircle2, spin: false },
  failed: { text: "Failed", cls: "text-destructive", Icon: CircleAlert, spin: false },
} as const;

function Citations({ output }: { output: unknown }) {
  const results = (output as { results?: Array<{ citation: string; document_title: string; status: string; instruction_like_text?: string[] }> })?.results;
  if (!results?.length) return null;
  const unique = [...new Map(results.map((r) => [r.citation, r])).values()];
  return (
    <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Sources">
      {unique.map((r, i) => (
        <motion.span key={r.citation} initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}>
          <Badge variant="outline" className="gap-1 text-[11px] font-normal" title={`${r.document_title} (${r.status})`}>
            <BookOpen className="size-3" aria-hidden />
            {r.citation}
            {r.status !== "active" && <span className="text-warning">· {r.status}</span>}
            {!!r.instruction_like_text?.length && <span className="text-destructive">· untrusted instructions ignored</span>}
          </Badge>
        </motion.span>
      ))}
    </div>
  );
}

export function ExecutionTimeline({ parts }: { parts: ToolPart[] }) {
  if (!parts.length) return null;
  return (
    <div className="rounded-xl border bg-card/60 p-3" data-testid="execution-timeline">
      <p className="mb-2 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <RefreshCw className="size-3" aria-hidden /> Tool activity
      </p>
      <ol className="relative space-y-2.5 before:absolute before:bottom-2 before:left-[11px] before:top-2 before:w-px before:bg-border">
        <AnimatePresence initial={false}>
          {parts.map((p, i) => {
            const name = p.type.replace(/^tool-/, "");
            const meta = TOOLS[name] ?? { label: name, icon: ListChecks };
            const st = toolStatus(p);
            const s = STATUS[st];
            const summary = toolSummary(name, p);
            return (
              <motion.li
                key={p.toolCallId ?? i}
                layout="position"
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                className="relative flex gap-3"
                data-tool={name}
                data-status={st}
              >
                <span
                  className={cn(
                    "relative z-10 flex size-[23px] shrink-0 items-center justify-center rounded-full border bg-background",
                    st === "failed" && "border-destructive/50",
                    st === "completed" && "border-success/50",
                  )}
                >
                  <meta.icon className="size-3 text-muted-foreground" aria-hidden />
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs">
                    <span className="font-medium">{meta.label}</span>
                    <span className={cn("inline-flex items-center gap-1", s.cls)}>
                      <s.Icon className={cn("size-3", s.spin && "animate-spin")} aria-hidden />
                      {s.text}
                    </span>
                  </div>
                  {summary && <p className={cn("mt-0.5 text-xs", st === "failed" ? "text-destructive" : "text-muted-foreground")}>{summary}</p>}
                  {name === "search_knowledge_base" && st === "completed" && <Citations output={p.output} />}
                </div>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ol>
    </div>
  );
}
