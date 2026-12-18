"use client";

import { useState } from "react";
import { Brain, History, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/app/confirm-dialog";
import { toast } from "sonner";
import { PageHeader } from "@/components/app/app-shell";
import { DataState } from "@/components/app/data-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api, ApiError, fmtDateTime, useApi } from "@/lib/client/api";

type Pref = { id: string; category: string; key: string; value: unknown; active: boolean; source_message: string | null; description: string; updated_at: string | null };
type Resp = { preferences: Pref[]; supported_keys: Record<string, string> };

function show(v: unknown) {
  if (v && typeof v === "object" && "value" in (v as object)) return String((v as { value: unknown }).value);
  return typeof v === "string" ? v : JSON.stringify(v);
}

export default function MemoryPage() {
  const [history, setHistory] = useState(false);
  const { data, error, loading, reload } = useApi<Resp>(`preferences${history ? "?include_history=true" : ""}`);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");

  async function save(k = key, v = value) {
    try {
      const r = await api<{ status: string; message?: string }>("preferences", { method: "PUT", body: { key: k, value: v } });
      toast.success(r.message ?? `Preference ${r.status}.`);
      setKey("");
      setValue("");
      reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not save.");
    }
  }
  const [confirmDialog, ask] = useConfirm();
  async function remove(p: Pref) {
    const ok = await ask({
      title: `Forget “${p.key}”?`,
      description: "The assistant will stop applying this preference. Its history is kept for auditing.",
      confirmLabel: "Forget",
    });
    if (!ok) return;
    try {
      await api(`preferences/${p.id}`, { method: "DELETE" });
      toast.success(`Forgot “${p.key}”.`);
      reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not delete.");
    }
  }

  return (
    <div className="mx-auto max-w-4xl p-6">
      {confirmDialog}
      <PageHeader
        icon={Brain}
        title="Persistent Memory"
        description="Structured preferences the assistant applies across conversations and restarts. The latest value wins; older values are kept as history. Company policy always takes priority."
        actions={
          <div className="flex items-center gap-2 text-sm">
            <Switch id="hist" checked={history} onCheckedChange={(c) => setHistory(c)} />
            <Label htmlFor="hist" className="flex items-center gap-1">
              <History className="size-4" /> Show history
            </Label>
          </div>
        }
      />
      <DataState loading={loading} error={error} empty={!data?.preferences.length} emptyText="No saved preferences. Tell the assistant e.g. “Don't schedule internal meetings before 10 AM.”" onRetry={reload} />
      <div className="space-y-2">
        {data?.preferences.map((p) => (
          <Card key={p.id} size="sm" className={p.active ? "" : "opacity-60"}>
            <CardContent className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="text-xs">{p.key}</code>
                  {!p.active && <Badge variant="outline">superseded</Badge>}
                </div>
                <p className="text-sm font-medium">{show(p.value)}</p>
                <p className="text-xs text-muted-foreground">
                  {p.description} · {fmtDateTime(p.updated_at)}
                  {p.source_message ? ` · from: “${p.source_message.slice(0, 120)}”` : ""}
                </p>
              </div>
              {p.active && (
                <Button variant="ghost" size="icon-sm" aria-label={`Delete ${p.key}`} onClick={() => remove(p)}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">Set a preference</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="pkey">Key</Label>
            <select id="pkey" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={key} onChange={(e) => setKey(e.target.value)}>
              <option value="">Choose…</option>
              {Object.entries(data?.supported_keys ?? {}).map(([k, d]) => (
                <option key={k} value={k}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="pval">Value</Label>
            <Input id="pval" placeholder="e.g. 10:00 or 30" value={value} onChange={(e) => setValue(e.target.value)} />
          </div>
          <Button onClick={() => save()} disabled={!key || !value.trim()}>
            Save
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
