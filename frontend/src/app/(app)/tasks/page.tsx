"use client";

import { useState } from "react";
import { BellRing, CheckSquare, ListTodo } from "lucide-react";
import { Input } from "@/components/ui/input";
import { matches } from "@/components/app/data-state";
import { PageHeader, useMe } from "@/components/app/app-shell";
import { DataState } from "@/components/app/data-state";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { fmtDateTime, useApi } from "@/lib/client/api";

type Task = { id: string; title: string; notes: string | null; due_at: string | null; status: string; created_at: string };
type Reminder = { id: string; title: string; remind_at: string; meeting_id: string | null; contact_id: string | null; status: string };

export default function TasksPage() {
  const me = useMe();
  const tasks = useApi<{ tasks: Task[] }>("tasks");
  const reminders = useApi<{ reminders: Reminder[] }>("reminders");
  const tz = me.clock.timezone;
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const taskRows = (tasks.data?.tasks ?? [])
    .filter((t) => matches(q, t.title, t.notes) && (status === "all" || t.status === status))
    .sort((a, b) => (a.due_at ?? "9999").localeCompare(b.due_at ?? "9999"));
  const reminderRows = (reminders.data?.reminders ?? []).filter((r) => matches(q, r.title)).sort((a, b) => a.remind_at.localeCompare(b.remind_at));
  const statuses = Array.from(new Set((tasks.data?.tasks ?? []).map((t) => t.status)));
  return (
    <div className="mx-auto max-w-5xl p-6">
      <PageHeader icon={CheckSquare} title="Tasks & Reminders" description="Created by approved or auto-run assistant plans. Reminders linked to a meeting move with it." />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input placeholder="Search tasks and reminders" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-sm" aria-label="Search tasks and reminders" />
        <select aria-label="Task status" className="h-9 rounded-md border bg-background px-2 text-sm" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All task statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><ListTodo className="size-4 text-primary" aria-hidden /> Tasks <span className="text-xs font-normal text-muted-foreground">({taskRows.length})</span></CardTitle>
          </CardHeader>
          <CardContent>
            <DataState loading={tasks.loading} error={tasks.error} empty={!taskRows.length} emptyText={tasks.data?.tasks.length ? "No tasks match the filters." : "No tasks yet. Ask the assistant to create one."} onRetry={tasks.reload} />
            <ul className="divide-y">
              {taskRows.map((t) => (
                <li key={t.id} className="py-2 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{t.title}</span>
                    <Badge variant="outline">{t.status}</Badge>
                  </div>
                  <p className="text-muted-foreground">{t.due_at ? `Due ${fmtDateTime(t.due_at, tz)}` : "No due date"}</p>
                  {t.notes && <p className="text-xs text-muted-foreground">{t.notes}</p>}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base"><BellRing className="size-4 text-primary" aria-hidden /> Reminders <span className="text-xs font-normal text-muted-foreground">({reminderRows.length})</span></CardTitle>
          </CardHeader>
          <CardContent>
            <DataState loading={reminders.loading} error={reminders.error} empty={!reminderRows.length} emptyText={reminders.data?.reminders.length ? "No reminders match." : "No reminders yet."} onRetry={reminders.reload} />
            <ul className="divide-y">
              {reminderRows.map((r) => (
                <li key={r.id} className="py-2 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{r.title}</span>
                    {r.meeting_id && <Badge variant="secondary">linked to meeting</Badge>}
                  </div>
                  <p className="text-muted-foreground">{fmtDateTime(r.remind_at, tz)}</p>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
