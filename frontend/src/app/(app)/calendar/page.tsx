"use client";

import { useState } from "react";
import { CalendarDays, Clock3, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader, useMe } from "@/components/app/app-shell";
import { DataState } from "@/components/app/data-state";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fmtDateTime, useApi } from "@/lib/client/api";

type Meeting = {
  id: string; title: string; start: string; end: string; duration_minutes: number; meeting_type: string; status: string; version: number;
  attendees: Array<{ id: string; name: string; type: string }>;
};
type Availability = { date: string; weekday: string; duration_minutes: number; duration_source: string; note: string; free_slots: Array<{ start: string; end: string }> };

export default function CalendarPage() {
  const me = useMe();
  const { data, error, loading, reload } = useApi<{ meetings: Meeting[] }>("meetings");
  const [day, setDay] = useState(me.clock.now.slice(0, 10));
  const [type, setType] = useState("internal");
  const avail = useApi<Availability>(`calendar/availability?date=${day}&meeting_type=${type}`);
  const tz = me.clock.timezone;
  const [scope, setScope] = useState<"upcoming" | "all">("upcoming");
  const meetings = (data?.meetings ?? [])
    .filter((m) => scope === "all" || new Date(m.end) >= new Date(me.clock.now))
    .sort((a, b) => a.start.localeCompare(b.start));
  return (
    <div className="mx-auto max-w-5xl p-6">
      <PageHeader icon={CalendarDays} title="Calendar & Meetings" description={`Times shown in ${tz}. Meetings are created only after you approve a plan in the assistant.`} />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <section aria-label="Meetings" className="space-y-3">
          <div className="flex items-center gap-1" role="group" aria-label="Meeting range">
            {(["upcoming", "all"] as const).map((v) => (
              <Button key={v} size="sm" variant={scope === v ? "secondary" : "ghost"} aria-pressed={scope === v} onClick={() => setScope(v)}>
                {v === "upcoming" ? "Upcoming" : "All meetings"}
              </Button>
            ))}
          </div>
          <DataState loading={loading} error={error} empty={!meetings.length} emptyText={scope === "upcoming" ? "No upcoming meetings." : "No meetings."} onRetry={reload} />
          {meetings.map((m) => (
            <Card key={m.id} size="sm">
              <CardHeader className="pb-1">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="text-base">{m.title}</CardTitle>
                  <Badge variant={m.meeting_type === "external" ? "default" : "secondary"}>{m.meeting_type}</Badge>
                  {m.status !== "scheduled" && <Badge variant="outline">{m.status}</Badge>}
                  {m.version > 1 && <span className="text-xs text-muted-foreground">updated (v{m.version})</span>}
                </div>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                <Clock3 className="mr-1 inline size-3.5" aria-hidden />
                {fmtDateTime(m.start, tz)} – {new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(m.end))} ({m.duration_minutes} min)
                <br />
                <Users className="mr-1 inline size-3.5" aria-hidden />
                With {m.attendees.map((a) => a.name).join(", ") || "—"}
              </CardContent>
            </Card>
          ))}
        </section>
        <aside aria-label="Availability" className="space-y-3">
          <Card size="sm">
            <CardHeader>
              <CardTitle className="text-base">Free slots</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="day">Day</Label>
                <Input id="day" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mtype">Meeting type</Label>
                <select id="mtype" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={type} onChange={(e) => setType(e.target.value)}>
                  <option value="internal">Internal</option>
                  <option value="external">External (policy rules apply)</option>
                </select>
              </div>
              <DataState loading={avail.loading} error={avail.error} empty={!avail.data?.free_slots?.length} emptyText="No free slots that satisfy the rules." />
              {avail.data && (
                <p className="text-xs text-muted-foreground">
                  {avail.data.weekday} · {avail.data.duration_minutes}-min slots ({avail.data.duration_source.replace(/_/g, " ")}). {avail.data.note}
                </p>
              )}
              <ul className="space-y-1 text-sm">
                {avail.data?.free_slots?.map((s) => (
                  <li key={s.start}>
                    {new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(s.start))} –{" "}
                    {new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(s.end))}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
