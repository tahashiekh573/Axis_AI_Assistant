"use client";

import { useState } from "react";
import { Mail, Pencil } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app/app-shell";
import { DataState, matches } from "@/components/app/data-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, fmtDateTime, useApi } from "@/lib/client/api";

type Draft = { id: string; to_email: string | null; subject: string; body: string; status: string; sent: boolean; updated_at: string };

function DraftCard({ d, onSaved }: { d: Draft; onSaved: (d: Draft) => void }) {
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(d.subject);
  const [body, setBody] = useState(d.body);
  async function save() {
    try {
      onSaved(await api<Draft>(`drafts/${d.id}`, { method: "PATCH", body: { subject, body } }));
      setEditing(false);
      toast.success("Draft saved.");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not save.");
    }
  }
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">{d.subject}</CardTitle>
          <Badge variant="outline">draft — not sent</Badge>
          {!editing && (
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setEditing(true)}>
              <Pencil className="size-3.5" /> Edit
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          To {d.to_email ?? "—"} · updated {fmtDateTime(d.updated_at)}
        </p>
      </CardHeader>
      <CardContent>
        {editing ? (
          <div className="space-y-2">
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" />
            <Textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Body" />
            <div className="flex gap-2">
              <Button size="sm" onClick={save} disabled={!subject.trim() || !body.trim()}>Save</Button>
              <Button size="sm" variant="outline" onClick={() => { setEditing(false); setSubject(d.subject); setBody(d.body); }}>Cancel</Button>
            </div>
          </div>
        ) : (
          <p className="whitespace-pre-wrap text-sm">{d.body}</p>
        )}
      </CardContent>
    </Card>
  );
}

export default function DraftsPage() {
  const { data, error, loading, reload, setData } = useApi<{ drafts: Draft[] }>("drafts");
  const [q, setQ] = useState("");
  const rows = (data?.drafts ?? []).filter((d) => matches(q, d.subject, d.body, d.to_email)).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return (
    <div className="mx-auto max-w-3xl p-6">
      <PageHeader icon={Mail} title="Email Drafts" description="Drafts are stored only. This prototype never sends email and is not connected to any mailbox." />
      <Input placeholder="Search subject, body or recipient" value={q} onChange={(e) => setQ(e.target.value)} className="mb-4 max-w-sm" aria-label="Search drafts" />
      <DataState loading={loading} error={error} empty={!rows.length} emptyText={data?.drafts.length ? "No drafts match." : "No drafts yet. Ask the assistant to draft an email."} onRetry={reload} />
      <div className="space-y-4">
        {rows.map((d) => (
          <DraftCard key={d.id} d={d} onSaved={(nd) => setData({ drafts: (data?.drafts ?? []).map((x) => (x.id === nd.id ? nd : x)) })} />
        ))}
      </div>
    </div>
  );
}
