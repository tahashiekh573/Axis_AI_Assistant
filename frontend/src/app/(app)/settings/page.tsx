"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, PlugZap, XCircle, Settings as SettingsIcon } from "lucide-react";
import { toast } from "sonner";
import { PageHeader, useMe } from "@/components/app/app-shell";
import { DataState } from "@/components/app/data-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError, fmtDateTime, useApi } from "@/lib/client/api";

type Usage = { kind: string; requests: number; errors: number; input_tokens: number; output_tokens: number; avg_latency_ms: number | null };
type Status = {
  usage: Usage[];
  recent_errors: Array<{ kind: string; code: string | null; message: string | null; at: string }>;
  last_check: { status: string; chat_model: string | null; embedding_model: string | null; detail: string | null; latency_ms: number | null; checked_at: string } | null;
};
type Provider = { id: "gemini" | "openai"; name: string; configured: boolean; keyHint: string | null; chatModel: string; visionModel: string; embeddingModel: string; embeddingDimensions: number; status: Status | null };
type Resp = {
  canSwitch: boolean;
  selected: string;
  active: { provider: string; model: string; live: boolean; reason: string };
  fallback: { enabled: boolean; provider: string; effective: unknown };
  embedding: { configuredProvider: string; provider: string; model: string; dimensions: number; live: boolean };
  providers: Provider[];
};

const STATUS_LABEL: Record<string, string> = {
  verified: "Verified",
  failed: "Failed",
  rate_limited: "Rate limited",
  quota_unavailable: "Quota unavailable",
  invalid_key: "Invalid key / no permission",
};

function connectionStatus(p: Provider) {
  if (!p.configured) return { label: "Not configured", variant: "outline" as const };
  const c = p.status?.last_check;
  if (!c) return { label: "Configured, not tested", variant: "secondary" as const };
  return { label: STATUS_LABEL[c.status] ?? c.status, variant: c.status === "verified" ? ("default" as const) : ("destructive" as const) };
}

export default function SettingsPage() {
  const me = useMe();
  const router = useRouter();
  const { data, error, loading, reload } = useApi<Resp>("/api/providers");
  const [confirm, setConfirm] = useState<Provider | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  async function test(p: Provider) {
    setConfirm(null);
    setTesting(p.id);
    try {
      const r = await api<{ status: string; detail: string; latency_ms: number }>("/api/providers/test", { body: { provider: p.id } });
      (r.status === "verified" ? toast.success : toast.error)(`${p.name}: ${STATUS_LABEL[r.status] ?? r.status} (${r.latency_ms} ms)`);
      reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Test failed.");
    } finally {
      setTesting(null);
    }
  }
  async function activate(id: string) {
    try {
      await api("/api/providers/active", { method: "PUT", body: { provider: id } });
      toast.success(`Active chat provider set to ${id}.`);
      reload();
      router.refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not switch.");
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <PageHeader icon={SettingsIcon} title="Settings" description="AI providers, models, connection status and usage. API keys live only in the server's .env file and are never sent to the browser." />
      <DataState loading={loading} error={error} onRetry={reload} />
      {data && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Active configuration</CardTitle>
              <CardDescription>{data.active.reason}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
              <div>
                Chat: <Badge variant={data.active.live ? "secondary" : "destructive"}>{data.active.live ? `${data.active.provider} · ${data.active.model}` : "MOCK (no live AI)"}</Badge>
              </div>
              <div>
                Embeddings: <code>{data.embedding.provider}/{data.embedding.model}</code> ({data.embedding.dimensions} dims){!data.embedding.live && " — mock"}
              </div>
              <div>
                Automatic fallback: <strong>{data.fallback.enabled ? `enabled → ${data.fallback.provider}` : "disabled"}</strong>
                <span className="block text-xs text-muted-foreground">Only for rate limits, quota, timeouts and outages — never for safety, auth or validation errors. Set AI_FALLBACK_ENABLED in .env.</span>
              </div>
              <div>
                Admin selection: <strong>{data.selected}</strong>
                {!data.canSwitch && <span className="block text-xs text-muted-foreground">Only an admin can switch providers.</span>}
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            {data.providers.map((p) => {
              const st = connectionStatus(p);
              const active = data.active.live && data.active.provider === p.id;
              return (
                <Card key={p.id} data-testid={`provider-${p.id}`}>
                  <CardHeader>
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-base">{p.name}</CardTitle>
                      <Badge variant={st.variant}>{st.label}</Badge>
                      {active && <Badge variant="secondary">active</Badge>}
                    </div>
                    <CardDescription>
                      API key: {p.configured ? p.keyHint : `not set — add ${p.id === "gemini" ? "GOOGLE_GENERATIVE_AI_API_KEY" : "OPENAI_API_KEY"} to the .env file at the repository root, then restart`}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                      <dt className="text-muted-foreground">Chat</dt>
                      <dd><code>{p.chatModel}</code></dd>
                      <dt className="text-muted-foreground">Vision</dt>
                      <dd><code>{p.visionModel}</code></dd>
                      <dt className="text-muted-foreground">Embedding</dt>
                      <dd><code>{p.embeddingModel}</code> ({p.embeddingDimensions})</dd>
                    </dl>
                    {p.status?.last_check && (
                      <p className="text-xs text-muted-foreground">
                        Last test {fmtDateTime(p.status.last_check.checked_at, me.clock.timezone)}: {p.status.last_check.detail}
                      </p>
                    )}
                    {!!p.status?.usage.length && (
                      <table className="w-full text-xs">
                        <thead className="text-muted-foreground">
                          <tr><th className="text-left font-normal">Usage</th><th className="text-right font-normal">Calls</th><th className="text-right font-normal">Errors</th><th className="text-right font-normal">Tokens in/out</th><th className="text-right font-normal">Avg ms</th></tr>
                        </thead>
                        <tbody>
                          {p.status.usage.map((u) => (
                            <tr key={u.kind}><td>{u.kind}</td><td className="text-right">{u.requests}</td><td className="text-right">{u.errors}</td><td className="text-right">{u.input_tokens}/{u.output_tokens}</td><td className="text-right">{u.avg_latency_ms ?? "—"}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {!!p.status?.recent_errors.length && (
                      <div className="space-y-1">
                        <p className="text-xs font-medium">Recent errors</p>
                        {p.status.recent_errors.map((e, i) => (
                          <p key={i} className="flex gap-1 text-xs text-destructive"><XCircle className="mt-0.5 size-3 shrink-0" />{e.code}: {e.message}</p>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={!p.configured || !!testing} onClick={() => setConfirm(p)}>
                        {testing === p.id ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />} Test connection
                      </Button>
                      {data.canSwitch && !active && (
                        <Button size="sm" disabled={!p.configured} onClick={() => activate(p.id)}>
                          <CheckCircle2 className="size-4" /> Use for chat
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
          {data.canSwitch && data.selected !== "mock" && (
            <Button variant="ghost" size="sm" onClick={() => activate("mock")}>Switch to labeled mock mode (no AI calls)</Button>
          )}
          <Alert>
            <AlertDescription className="text-xs">
              Switching the chat provider does not change the embedding space. Documents are indexed per (provider, model, dimensions) and spaces are never mixed;
              change EMBEDDING_PROVIDER in .env and re-index to use another space.
            </AlertDescription>
          </Alert>
        </>
      )}
      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Test {confirm?.name}?</DialogTitle>
            <DialogDescription>
              This makes one very small live chat request and one embedding request to {confirm?.name} using the configured key
              (a few dozen tokens). On a paid plan this may incur a tiny charge; on the Gemini free tier it counts against your free quota.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button onClick={() => confirm && test(confirm)}>Run test</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
