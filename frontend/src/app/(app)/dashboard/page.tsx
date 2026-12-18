"use client";

import Link from "next/link";
import {
  ArrowRight, BookOpen, Bot, Brain, CalendarDays, CheckCircle2, CircleDashed, History, LayoutDashboard, ListChecks, Mail, ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader, ProviderBadge, useMe } from "@/components/app/app-shell";
import { Stagger, StaggerItem } from "@/components/app/motion";
import { DataState } from "@/components/app/data-state";
import { fmtDateTime, useApi } from "@/lib/client/api";
import type { Plan } from "@/lib/client/types";
import { cn } from "@/lib/utils";

type Meeting = { id: string; title: string; start: string; end: string; meeting_type: string; status: string; attendees: Array<{ name: string }> };
type Task = { id: string; title: string; status: string; due_at: string | null };
type Reminder = { id: string; title: string; status: string; remind_at: string };
type Conversation = { id: string; title: string | null; updated_at: string; message_count: number };
type Doc = { id: string; status: string };

/** Overview built only from the signed-in user's stored data: no sample numbers, no synthetic activity. */
export default function DashboardPage() {
  const me = useMe();
  const meetings = useApi<{ meetings: Meeting[] }>("meetings");
  const tasks = useApi<{ tasks: Task[] }>("tasks");
  const reminders = useApi<{ reminders: Reminder[] }>("reminders");
  const drafts = useApi<{ drafts: unknown[] }>("drafts");
  const plans = useApi<{ plans: Plan[] }>("action-plans");
  const convs = useApi<{ conversations: Conversation[] }>("conversations");
  const prefs = useApi<{ preferences: unknown[] }>("preferences");
  const docs = useApi<{ documents: Doc[] }>("documents");

  const now = new Date(me.clock.now).getTime();
  const upcoming = (meetings.data?.meetings ?? [])
    .filter((m) => m.status === "scheduled" && new Date(m.end).getTime() >= now)
    .sort((a, b) => a.start.localeCompare(b.start));
  const pending = (plans.data?.plans ?? []).filter((p) => p.status === "PENDING_APPROVAL");
  const attention = (plans.data?.plans ?? []).filter((p) => p.status === "PARTIALLY_FAILED" || p.status === "FAILED");
  const openTasks = (tasks.data?.tasks ?? []).filter((t) => t.status !== "done" && t.status !== "completed");
  const activeReminders = (reminders.data?.reminders ?? []).filter((r) => r.status === "scheduled" || r.status === "pending");

  const stats = [
    { label: "Upcoming meetings", value: meetings.data ? upcoming.length : null, icon: CalendarDays, href: "/calendar" },
    { label: "Awaiting your approval", value: plans.data ? pending.length : null, icon: CircleDashed, href: "#approvals", tone: pending.length ? "warn" : undefined },
    { label: "Open tasks", value: tasks.data ? openTasks.length : null, icon: ListChecks, href: "/tasks" },
    { label: "Active reminders", value: reminders.data ? activeReminders.length : null, icon: CheckCircle2, href: "/tasks" },
    { label: "Email drafts", value: drafts.data ? drafts.data.drafts.length : null, icon: Mail, href: "/drafts" },
    { label: "Saved preferences", value: prefs.data ? prefs.data.preferences.length : null, icon: Brain, href: "/memory" },
  ];

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <PageHeader
        icon={LayoutDashboard}
        title={`Welcome back, ${me.user.display_name.split(" ")[0]}`}
        description="An overview of your own stored data. Everything here comes from the database; nothing is sample data."
        actions={
          <Button nativeButton={false} render={<Link href="/assistant" />}>
            <Bot className="size-4" aria-hidden /> Open assistant
          </Button>
        }
      />

      <Stagger className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {stats.map((s) => (
          <StaggerItem key={s.label}>
            <Link
              href={s.href}
              className={cn(
                "surface group flex h-full flex-col justify-between gap-3 p-4 outline-none transition-transform hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring",
                s.tone === "warn" && "border-warning/50",
              )}
            >
              <s.icon className={cn("size-4 text-muted-foreground", s.tone === "warn" && "text-warning")} aria-hidden />
              <div>
                <p className="text-2xl font-semibold tabular-nums" data-testid={`stat-${s.label}`}>{s.value ?? "–"}</p>
                <p className="text-xs text-muted-foreground">{s.label}</p>
              </div>
            </Link>
          </StaggerItem>
        ))}
      </Stagger>

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <section className="surface p-5 lg:col-span-2" aria-labelledby="upcoming-h">
          <Header id="upcoming-h" title="Upcoming meetings" href="/calendar" />
          <DataState loading={meetings.loading} error={meetings.error} empty={!upcoming.length} emptyText="No upcoming meetings." icon={CalendarDays} onRetry={meetings.reload} />
          <ul className="divide-y">
            {upcoming.slice(0, 5).map((m) => (
              <li key={m.id} className="flex items-center gap-3 py-3">
                <div className="flex w-14 shrink-0 flex-col items-center rounded-lg bg-primary/10 py-1.5 text-primary">
                  <span className="text-[10px] font-medium uppercase">{new Date(m.start).toLocaleDateString("en-GB", { month: "short", timeZone: me.clock.timezone })}</span>
                  <span className="text-lg font-semibold leading-none">{new Date(m.start).toLocaleDateString("en-GB", { day: "2-digit", timeZone: me.clock.timezone })}</span>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{m.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {fmtDateTime(m.start, me.clock.timezone)} · {m.meeting_type}
                    {m.attendees.length ? ` · ${m.attendees.map((a) => a.name).join(", ")}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="surface p-5" aria-labelledby="ai-h">
          <h2 id="ai-h" className="mb-3 text-sm font-semibold">AI configuration</h2>
          <ProviderBadge ai={me.ai} />
          <dl className="mt-4 space-y-2 text-xs">
            <Row k="Chat model" v={`${me.ai.provider} / ${me.ai.model}`} />
            <Row k="Embeddings" v={`${me.ai.embedding.model} (${me.ai.embedding.dimensions}d)${me.ai.embedding.live ? "" : " — mock"}`} />
            <Row k="Paid fallback" v={me.ai.fallback ? "enabled" : "disabled"} />
            <Row k="Knowledge docs" v={docs.data ? `${docs.data.documents.filter((d) => d.status === "active").length} active / ${docs.data.documents.length}` : "–"} />
          </dl>
          <Button variant="outline" size="sm" className="mt-4 w-full" nativeButton={false} render={<Link href="/settings" />}>
            Provider settings <ArrowRight className="size-3.5" aria-hidden />
          </Button>
        </section>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <section id="approvals" className="surface p-5" aria-labelledby="approvals-h">
          <Header id="approvals-h" title="Needs your attention" />
          <DataState loading={plans.loading} error={plans.error} empty={!pending.length && !attention.length} emptyText="No plans are waiting for approval or retry." icon={ShieldAlert} onRetry={plans.reload} />
          <ul className="space-y-2">
            {[...pending, ...attention].slice(0, 6).map((p) => (
              <li key={p.id}>
                <Link
                  href={p.conversation_id ? `/assistant?c=${p.conversation_id}` : "/assistant"}
                  className="flex items-center gap-3 rounded-lg border p-3 text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className={cn("size-2 shrink-0 rounded-full", p.status === "PENDING_APPROVAL" ? "bg-warning" : "bg-destructive")} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{p.title}</span>
                  <span className="text-xs text-muted-foreground">v{p.version} · {p.status.replace(/_/g, " ").toLowerCase()}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section className="surface p-5" aria-labelledby="recent-h">
          <Header id="recent-h" title="Recent conversations" href="/conversations" />
          <DataState loading={convs.loading} error={convs.error} empty={!convs.data?.conversations.length} emptyText="No conversations yet. Start one in the assistant." icon={History} onRetry={convs.reload} />
          <ul className="space-y-1">
            {(convs.data?.conversations ?? []).slice(0, 6).map((c) => (
              <li key={c.id}>
                <Link href={`/assistant?c=${c.id}`} className="flex items-center gap-3 rounded-lg px-2 py-2 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                  <History className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{c.title || "Untitled conversation"}</span>
                  <span className="text-xs text-muted-foreground">{c.message_count} msg</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <p className="mt-6 flex items-center gap-2 text-xs text-muted-foreground">
        <BookOpen className="size-3.5" aria-hidden /> Times use the {me.clock.mode === "demo_reference_clock" ? "assessment demo clock" : "server clock"} ({me.clock.timezone}).
      </p>
    </div>
  );
}

function Header({ id, title, href }: { id: string; title: string; href?: string }) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <h2 id={id} className="text-sm font-semibold">{title}</h2>
      {href && (
        <Link href={href} className="flex items-center gap-1 rounded text-xs text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          View all <ArrowRight className="size-3" aria-hidden />
        </Link>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="truncate text-right font-medium">{v}</dd>
    </div>
  );
}
