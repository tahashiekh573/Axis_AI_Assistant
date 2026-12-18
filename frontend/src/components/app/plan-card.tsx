"use client";

import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, Check, CheckCircle2, CircleDashed, Clock, ListChecks, Loader2, Pencil, RotateCcw, ShieldCheck, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, fmtDateTime } from "@/lib/client/api";
import type { Plan, Step } from "@/lib/client/types";
import { cn } from "@/lib/utils";

const TOOL_LABEL: Record<string, string> = {
  create_contact: "Save contact",
  create_meeting: "Schedule meeting",
  update_meeting: "Update meeting",
  create_task: "Create task",
  create_reminder: "Set reminder",
  draft_email: "Draft email",
};

function statusIcon(s: string) {
  switch (s) {
    case "SUCCEEDED":
      return <CheckCircle2 className="size-4 text-success" aria-hidden />;
    case "FAILED":
      return <XCircle className="size-4 text-destructive" aria-hidden />;
    case "BLOCKED":
      return <AlertTriangle className="size-4 text-warning" aria-hidden />;
    case "EXECUTING":
      return <Loader2 className="size-4 animate-spin" aria-hidden />;
    case "PENDING_APPROVAL":
      return <Clock className="size-4 text-warning" aria-hidden />;
    default:
      return <CircleDashed className="size-4 text-muted-foreground" aria-hidden />;
  }
}

function summarize(step: Step): string {
  const a = step.args as Record<string, unknown>;
  const pv = (step.preview ?? {}) as Record<string, unknown>;
  const parts: string[] = [];
  if (a.title) parts.push(String(a.title));
  if (a.name) parts.push(String(a.name));
  if (a.subject) parts.push(`“${a.subject}”`);
  const start = (pv.start ?? a.start) as string | undefined;
  if (start) parts.push(fmtDateTime(start));
  const dur = (pv.duration_minutes ?? a.duration_minutes) as number | undefined;
  if (dur) parts.push(`${dur} min${pv.duration_source ? ` (${String(pv.duration_source).replace(/_/g, " ")})` : ""}`);
  const remind = (pv.remind_at ?? a.remind_at) as string | undefined;
  if (remind) parts.push(`remind ${fmtDateTime(remind)}`);
  if (a.due_at) parts.push(`due ${fmtDateTime(String(a.due_at))}`);
  const attendees = pv.attendees as string[] | undefined;
  if (attendees?.length) parts.push(`with ${attendees.join(", ")}`);
  if (pv.to) parts.push(`to ${pv.to}`);
  const prev = pv.previous as { start?: string } | undefined;
  if (prev?.start) parts.push(`(was ${fmtDateTime(prev.start)})`);
  return parts.join(" · ");
}

const EDITABLE: Record<string, Array<{ key: string; label: string; type: "text" | "number" | "datetime" | "textarea" }>> = {
  create_meeting: [
    { key: "title", label: "Title", type: "text" },
    { key: "start", label: "Start (ISO, local offset)", type: "datetime" },
    { key: "duration_minutes", label: "Duration (minutes)", type: "number" },
  ],
  update_meeting: [
    { key: "title", label: "New title", type: "text" },
    { key: "start", label: "New start (ISO, local offset)", type: "datetime" },
    { key: "duration_minutes", label: "Duration (minutes)", type: "number" },
  ],
  create_task: [
    { key: "title", label: "Title", type: "text" },
    { key: "due_at", label: "Due (ISO)", type: "datetime" },
  ],
  create_reminder: [
    { key: "title", label: "Title", type: "text" },
    { key: "remind_at", label: "Remind at (ISO)", type: "datetime" },
    { key: "offset_minutes", label: "Offset from meeting (minutes, negative = before)", type: "number" },
  ],
  draft_email: [
    { key: "subject", label: "Subject", type: "text" },
    { key: "body", label: "Body", type: "textarea" },
  ],
  create_contact: [
    { key: "name", label: "Name", type: "text" },
    { key: "email", label: "Email", type: "text" },
    { key: "company", label: "Company", type: "text" },
    { key: "title", label: "Job title", type: "text" },
  ],
};

function EditStepDialog({ plan, step, onClose, onSaved }: { plan: Plan; step: Step; onClose: () => void; onSaved: (p: Plan) => void }) {
  const fields = EDITABLE[step.tool] ?? [];
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, step.args[f.key] === undefined || step.args[f.key] === null ? "" : String(step.args[f.key])])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const changes: Record<string, unknown> = {};
    for (const f of fields) {
      const before = step.args[f.key] === undefined || step.args[f.key] === null ? "" : String(step.args[f.key]);
      if (values[f.key] === before) continue;
      changes[f.key] = values[f.key] === "" ? null : f.type === "number" ? Number(values[f.key]) : values[f.key];
    }
    if (!Object.keys(changes).length) return onClose();
    setBusy(true);
    setError(null);
    try {
      const { plan: p } = await api<{ plan: Plan }>(`action-plans/${plan.id}/steps/${step.ref}`, { method: "PATCH", body: { changes } });
      toast.success("Step updated — the plan needs approval again.");
      onSaved(p);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not update the step.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit: {TOOL_LABEL[step.tool] ?? step.tool}</DialogTitle>
          <DialogDescription>Changes are validated by the server and create a new plan version that must be approved again.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {fields.map((f) => (
            <div key={f.key} className="space-y-1">
              <Label htmlFor={`f-${f.key}`}>{f.label}</Label>
              {f.type === "textarea" ? (
                <Textarea id={`f-${f.key}`} rows={6} value={values[f.key]} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
              ) : (
                <Input id={`f-${f.key}`} inputMode={f.type === "number" ? "numeric" : undefined} value={values[f.key]} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
              )}
            </div>
          ))}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" />} Save changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PlanCard({ initial, refreshOnMount = false }: { initial: Plan; refreshOnMount?: boolean }) {
  const [plan, setPlan] = useState<Plan>(initial);
  useEffect(() => {
    // Plans stored in chat history are snapshots; show the real current state.
    if (refreshOnMount) api<Plan>(`action-plans/${initial.id}`).then(setPlan).catch(() => undefined);
  }, [refreshOnMount, initial.id]);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<Step | null>(null);
  const reduce = useReducedMotion();

  async function act(kind: "approve" | "reject" | "retry" | "refresh", stepRef?: string) {
    setBusy(kind);
    try {
      let p: Plan;
      if (kind === "refresh") p = await api<Plan>(`action-plans/${plan.id}`);
      else if (kind === "approve")
        p = (
          await api<{ plan: Plan }>(`action-plans/${plan.id}/approve`, {
            body: { version: plan.version, payload_hash: plan.payload_hash },
            headers: { "Idempotency-Key": crypto.randomUUID() },
          })
        ).plan;
      else if (kind === "retry")
        p = (
          await api<{ plan: Plan }>(`action-plans/${plan.id}/retry`, {
            body: stepRef ? { step_ref: stepRef } : {},
            headers: { "Idempotency-Key": crypto.randomUUID() },
          })
        ).plan;
      else p = (await api<{ plan: Plan }>(`action-plans/${plan.id}/reject`, { body: {} })).plan;
      setPlan(p);
      if (kind === "approve") toast[p.status === "SUCCEEDED" ? "success" : "warning"](p.status === "SUCCEEDED" ? "Approved and executed." : `Plan is ${p.status.toLowerCase().replace(/_/g, " ")}.`);
    } catch (e) {
      const err = e instanceof ApiError ? e : null;
      toast.error(err?.message ?? "Action failed.");
      if (err?.code === "STALE_APPROVAL" || err?.code === "INVALID_PLAN_STATE") {
        const p = await api<Plan>(`action-plans/${plan.id}`).catch(() => null);
        if (p) setPlan(p);
      }
    } finally {
      setBusy(null);
    }
  }

  const pending = plan.status === "PENDING_APPROVAL";
  const canRetry = plan.steps.some((s) => s.status === "FAILED" || s.status === "BLOCKED") && ["FAILED", "PARTIALLY_FAILED"].includes(plan.status);

  return (
    <motion.div initial={reduce ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
      <Card className={cn("overflow-hidden border-l-4", pending ? "border-l-warning" : plan.status === "SUCCEEDED" ? "border-l-success" : ["FAILED", "PARTIALLY_FAILED"].includes(plan.status) ? "border-l-destructive" : "border-l-primary/60")} data-testid="plan-card" data-plan-status={plan.status}>
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center gap-2">
            <ListChecks className="size-4 text-primary" aria-hidden />
            <CardTitle className="text-base">{plan.title}</CardTitle>
            <Badge variant={pending ? "default" : plan.status === "SUCCEEDED" ? "secondary" : plan.status === "FAILED" || plan.status === "PARTIALLY_FAILED" ? "destructive" : "outline"}>
              {plan.status.replace(/_/g, " ")}
            </Badge>
            <span className="text-xs text-muted-foreground">v{plan.version} · {plan.steps.length} action{plan.steps.length === 1 ? "" : "s"}</span>
          </div>
          {pending && <CardDescription>Nothing has been changed yet. Review the actions and approve this exact version to run them.</CardDescription>}
        </CardHeader>
        <CardContent className="space-y-3">
          <ol className="space-y-2">
            {plan.steps.map((s, idx) => (
              <motion.li
                key={s.ref}
                layout={!reduce}
                className={cn(
                  "flex items-start gap-3 rounded-lg border bg-background/60 p-3 text-sm transition-colors",
                  s.status === "FAILED" && "border-destructive/40 bg-destructive/5",
                  s.status === "SUCCEEDED" && "border-success/30",
                )}
                data-step-status={s.status}
              >
                <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold" aria-hidden>
                  {idx + 1}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{TOOL_LABEL[s.tool] ?? s.tool}</span>
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      {statusIcon(s.status)}
                      {s.status.replace(/_/g, " ").toLowerCase()}
                    </span>
                    {s.requires_approval && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-1.5 py-px text-[10px] font-medium">
                        <ShieldCheck className="size-3" aria-hidden /> approval required
                      </span>
                    )}
                    {s.depends_on?.length > 0 && (
                      <span className="text-[11px] text-muted-foreground">
                        after step {s.depends_on.map((d) => plan.steps.findIndex((x) => x.ref === d) + 1 || d).join(", ")}
                      </span>
                    )}
                    {s.attempts > 1 && <span className="text-xs text-muted-foreground">({s.attempts} attempts)</span>}
                  </div>
                  <p className="break-words text-muted-foreground">{summarize(s)}</p>
                  {s.tool === "draft_email" && typeof s.args.body === "string" && (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground">Show draft body</summary>
                      <p className="mt-1 whitespace-pre-wrap rounded bg-muted p-2">{s.args.body}</p>
                    </details>
                  )}
                  {s.error && (
                    <p className="text-xs text-destructive" role="alert">
                      {s.error.code}: {s.error.message}
                    </p>
                  )}
                </div>
                {pending && EDITABLE[s.tool] && (
                  <Button variant="ghost" size="icon-sm" aria-label={`Edit ${TOOL_LABEL[s.tool]}`} onClick={() => setEditing(s)}>
                    <Pencil className="size-3.5" />
                  </Button>
                )}
                {!pending && (s.status === "FAILED" || s.status === "BLOCKED") && canRetry && (
                  <Button variant="ghost" size="icon-sm" aria-label={`Retry step ${idx + 1}`} onClick={() => act("retry", s.ref)} disabled={!!busy}>
                    <RotateCcw className="size-3.5" />
                  </Button>
                )}
              </motion.li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            {pending && (
              <>
                <Button size="sm" onClick={() => act("approve")} disabled={!!busy}>
                  {busy === "approve" ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Approve
                </Button>
                <Button size="sm" variant="outline" onClick={() => act("reject")} disabled={!!busy}>
                  <X className="size-4" /> Reject
                </Button>
              </>
            )}
            {canRetry && (
              <Button size="sm" variant="outline" onClick={() => act("retry")} disabled={!!busy}>
                {busy === "retry" ? <Loader2 className="size-4 animate-spin" /> : <RotateCcw className="size-4" />} Retry failed steps
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => act("refresh")} disabled={!!busy}>
              Refresh
            </Button>
          </div>
        </CardContent>
      </Card>
      {editing && <EditStepDialog plan={plan} step={editing} onClose={() => setEditing(null)} onSaved={setPlan} />}
    </motion.div>
  );
}
