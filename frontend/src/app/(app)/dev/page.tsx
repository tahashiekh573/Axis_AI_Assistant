"use client";

import { useState } from "react";
import { FlaskConical, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader, useMe } from "@/components/app/app-shell";
import { DataState } from "@/components/app/data-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, fmtDateTime, useApi } from "@/lib/client/api";

type Inj = { id: string; tool: string; mode: string; remaining: number };
type Exec = { id: string; tool: string; attempt: number; status: string; error_code: string | null; error_message: string | null; latency_ms: number | null; started_at: string };
type Ev = { id: string; action: string; outcome: string; resource_type: string | null; resource_id: string | null; details: unknown; created_at: string };

export default function DevPage() {
  const me = useMe();
  const inj = useApi<{ injections: Inj[]; injectable_tools: string[] }>(me.dev_tools_enabled ? "dev/failure-injections" : null);
  const execs = useApi<{ executions: Exec[] }>("tool-executions?limit=50");
  const events = useApi<{ events: Ev[] }>("audit-logs?limit=50");
  const [tool, setTool] = useState("create_reminder");
  const [mode, setMode] = useState("fail_next");

  if (!me.dev_tools_enabled)
    return (
      <div className="p-6">
        <Alert><AlertDescription>Development tools are disabled in this environment.</AlertDescription></Alert>
      </div>
    );

  async function add() {
    try {
      await api("dev/failure-injections", { body: { tool, mode, count: 1 } });
      toast.success(`Next ${tool} execution will fail (${mode}).`);
      inj.reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed.");
    }
  }
  async function clear() {
    await api("dev/failure-injections", { method: "DELETE" }).catch(() => undefined);
    inj.reload();
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <PageHeader icon={FlaskConical} title="Dev: Evaluation & Failure Controls" description="Development only (disabled when APP_ENV=production). Injections affect only your own tool executions." />
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base"><FlaskConical className="size-4" /> Failure injection</CardTitle>
          <CardDescription>
            fail_next: the next execution fails permanently (use Retry on the plan). transient: fails once and is retried automatically with backoff. fail_always: fails until cleared.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="tool">Tool</Label>
              <select id="tool" className="h-9 rounded-md border bg-background px-2 text-sm" value={tool} onChange={(e) => setTool(e.target.value)}>
                {(inj.data?.injectable_tools ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="mode">Mode</Label>
              <select id="mode" className="h-9 rounded-md border bg-background px-2 text-sm" value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="fail_next">fail_next</option>
                <option value="transient">transient</option>
                <option value="fail_always">fail_always</option>
              </select>
            </div>
            <Button onClick={add}>Inject</Button>
            <Button variant="outline" onClick={clear}><Trash2 className="size-4" /> Clear all</Button>
          </div>
          <DataState loading={inj.loading} error={inj.error} empty={!inj.data?.injections.length} emptyText="No active injections." />
          <div className="flex flex-wrap gap-2">
            {inj.data?.injections.map((i) => <Badge key={i.id} variant="destructive">{i.tool} · {i.mode} · {i.remaining} left</Badge>)}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Tool executions</CardTitle>
          <CardDescription>Every attempt is logged, including injected failures and retries.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button size="sm" variant="ghost" onClick={execs.reload} className="mb-2">Refresh</Button>
          <DataState loading={execs.loading} error={execs.error} empty={!execs.data?.executions.length} emptyText="No executions yet." />
          {!!execs.data?.executions.length && (
            <Table>
              <TableHeader><TableRow><TableHead>Time</TableHead><TableHead>Tool</TableHead><TableHead>Attempt</TableHead><TableHead>Status</TableHead><TableHead>Error</TableHead><TableHead>ms</TableHead></TableRow></TableHeader>
              <TableBody>
                {execs.data.executions.map((x) => (
                  <TableRow key={x.id}>
                    <TableCell className="text-xs">{fmtDateTime(x.started_at)}</TableCell>
                    <TableCell>{x.tool}</TableCell>
                    <TableCell>{x.attempt}</TableCell>
                    <TableCell><Badge variant={x.status === "succeeded" ? "secondary" : x.status === "failed" ? "destructive" : "outline"}>{x.status}</Badge></TableCell>
                    <TableCell className="max-w-64 truncate text-xs" title={x.error_message ?? ""}>{x.error_code ?? "—"}</TableCell>
                    <TableCell>{x.latency_ms ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Audit log (yours)</CardTitle>
        </CardHeader>
        <CardContent>
          <Button size="sm" variant="ghost" onClick={events.reload} className="mb-2">Refresh</Button>
          <DataState loading={events.loading} error={events.error} empty={!events.data?.events.length} />
          <ul className="space-y-1 text-xs">
            {events.data?.events.map((e) => (
              <li key={e.id} className="flex flex-wrap gap-2">
                <span className="text-muted-foreground">{fmtDateTime(e.created_at)}</span>
                <span className="font-medium">{e.action}</span>
                <Badge variant={e.outcome === "success" ? "outline" : "destructive"} className="text-[10px]">{e.outcome}</Badge>
                <span className="truncate text-muted-foreground">{e.resource_type} {e.resource_id}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">Evaluation runs are executed from the command line (see docs/testing.md); results are written to evaluation/results/.</p>
    </div>
  );
}
