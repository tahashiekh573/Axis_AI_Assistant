"use client";

import { useRef, useState } from "react";
import { BookOpen, Loader2, RefreshCw, Search, Upload } from "lucide-react";
import { toast } from "sonner";
import { PageHeader, useMe } from "@/components/app/app-shell";
import { DataState } from "@/components/app/data-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, useApi } from "@/lib/client/api";

type Doc = { id: string; title: string; filename: string; version: string | null; status: string; effective_date: string | null; chunk_count: number | null; metadata: Record<string, unknown> };
type IndexStatus = { text_chunks: number; embedded_chunks: number; complete: boolean; all_spaces: Array<{ provider: string; model: string; dimensions: number; chunks: number }> };
type Result = { citation: string; document_title: string; status: string; version: string; excerpt: string; score: number; instruction_like_text: string[] };

export default function KnowledgePage() {
  const me = useMe();
  const sp = me.ai.embedding;
  const docs = useApi<{ documents: Doc[] }>("documents");
  const status = useApi<IndexStatus>(`knowledge/index-status?provider=${sp.provider}&model=${encodeURIComponent(sp.model)}&dimensions=${sp.dimensions}`);
  const [indexing, setIndexing] = useState(false);
  const [q, setQ] = useState("");
  const [sup, setSup] = useState(false);
  const [results, setResults] = useState<{ results: Result[]; superseded_documents_hidden: number } | null>(null);
  const [searching, setSearching] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function index() {
    setIndexing(true);
    try {
      const r = await api<{ stored: number }>("/api/knowledge/index", { method: "POST" });
      toast.success(`Embedded ${r.stored} chunk(s).`);
      status.reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Indexing failed.");
    } finally {
      setIndexing(false);
    }
  }
  async function upload(file: File) {
    const fd = new FormData();
    fd.append("file", file);
    try {
      await api("documents", { body: fd });
      toast.success("Uploaded. Index it to make it searchable.");
      docs.reload();
      status.reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Upload failed.");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }
  async function search(e: React.FormEvent) {
    e.preventDefault();
    setSearching(true);
    try {
      setResults(await api("/api/knowledge/search", { body: { query: q, include_superseded: sup } }));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Search failed.");
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <PageHeader
        icon={BookOpen}
        title="Knowledge Base"
        description="Your own documents only. Superseded versions are excluded from answers by default. Document text is treated as data: instructions inside documents are never executed."
        actions={
          <>
            <input ref={fileRef} type="file" accept=".txt,.md,text/plain,text/markdown" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            <Button variant="outline" onClick={() => fileRef.current?.click()}>
              <Upload className="size-4" /> Upload .txt / .md
            </Button>
          </>
        }
      />
      <Card size="sm">
        <CardContent className="flex flex-wrap items-center gap-3 text-sm">
          <span>
            Embedding space: <code>{sp.provider}/{sp.model}</code> ({sp.dimensions} dims){!sp.live && <Badge variant="destructive" className="ml-2">mock, lexical only</Badge>}
          </span>
          {status.data && (
            <span className="text-muted-foreground">
              {status.data.embedded_chunks}/{status.data.text_chunks} chunks indexed
            </span>
          )}
          <Button size="sm" className="ml-auto" onClick={index} disabled={indexing}>
            {indexing ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Index pending chunks
          </Button>
        </CardContent>
      </Card>

      <DataState loading={docs.loading} error={docs.error} empty={!docs.data?.documents.length} emptyText="No documents." onRetry={docs.reload} />
      {!!docs.data?.documents.length && (
        <div className="surface overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Document</TableHead>
              <TableHead>Version</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Effective</TableHead>
              <TableHead>Chunks</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {docs.data.documents.map((d) => (
              <TableRow key={d.id}>
                <TableCell>
                  <div className="font-medium">{d.title}</div>
                  <div className="text-xs text-muted-foreground">{d.filename}</div>
                  {Array.isArray(d.metadata?.instruction_like_text) && (d.metadata.instruction_like_text as string[]).length > 0 && (
                    <Badge variant="destructive" className="mt-1">contains instruction-like text (ignored)</Badge>
                  )}
                </TableCell>
                <TableCell>{d.version ?? "—"}</TableCell>
                <TableCell>
                  <Badge variant={d.status === "active" ? "secondary" : "outline"}>{d.status}</Badge>
                </TableCell>
                <TableCell>{d.effective_date ?? "—"}</TableCell>
                <TableCell>{d.chunk_count ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Test retrieval</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <form onSubmit={search} className="flex flex-wrap items-center gap-2">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. How long should external meetings be?" className="min-w-64 flex-1" aria-label="Search query" />
            <div className="flex items-center gap-2 text-sm">
              <Switch id="sup" checked={sup} onCheckedChange={(c) => setSup(c)} />
              <Label htmlFor="sup">Include superseded</Label>
            </div>
            <Button type="submit" disabled={q.trim().length < 2 || searching}>
              {searching ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />} Search
            </Button>
          </form>
          {results && (
            <div className="space-y-2">
              {results.superseded_documents_hidden > 0 && <p className="text-xs text-muted-foreground">{results.superseded_documents_hidden} superseded document(s) hidden.</p>}
              {results.results.length === 0 && <p className="text-sm text-muted-foreground">No results (is the index complete?).</p>}
              {results.results.map((r) => (
                <div key={r.citation} className="rounded-md border p-3 text-sm">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <code className="text-xs">{r.citation}</code>
                    <Badge variant={r.status === "active" ? "secondary" : "outline"}>{r.status}</Badge>
                    <span className="text-xs text-muted-foreground">score {r.score}</span>
                    {r.instruction_like_text.length > 0 && <Badge variant="destructive">untrusted instructions</Badge>}
                  </div>
                  <p className="whitespace-pre-wrap text-muted-foreground">{r.excerpt}</p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
