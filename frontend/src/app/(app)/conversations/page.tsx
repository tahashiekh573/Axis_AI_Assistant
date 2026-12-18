"use client";

import { useState } from "react";
import Link from "next/link";
import { MessagesSquare, Trash2 } from "lucide-react";
import { useConfirm } from "@/components/app/confirm-dialog";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { PageHeader } from "@/components/app/app-shell";
import { DataState, matches } from "@/components/app/data-state";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, fmtDateTime, useApi } from "@/lib/client/api";

type Conv = { id: string; title: string | null; updated_at: string; message_count: number | null };

export default function ConversationsPage() {
  const { data, error, loading, reload } = useApi<{ conversations: Conv[] }>("conversations");
  const [confirmDialog, ask] = useConfirm();
  const [q, setQ] = useState("");
  const rows = (data?.conversations ?? []).filter((c) => matches(q, c.title ?? "Untitled conversation"));
  async function remove(id: string) {
    const ok = await ask({
      title: "Delete conversation?",
      description: "This deletes the conversation and its messages. Saved meetings, tasks, contacts and preferences are not affected.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    try {
      await api(`conversations/${id}`, { method: "DELETE" });
      toast.success("Conversation deleted.");
      reload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not delete.");
    }
  }
  return (
    <div className="mx-auto max-w-4xl p-6">
      <PageHeader icon={MessagesSquare} title="Conversation History" description="Your conversations. Long-term memory is stored separately as structured preferences, not as chat history." />
      {confirmDialog}
      <Input placeholder="Search by title" value={q} onChange={(e) => setQ(e.target.value)} className="mb-4 max-w-sm" aria-label="Search conversations" />
      <DataState loading={loading} error={error} empty={!rows.length} emptyText={data?.conversations.length ? "No conversations match." : "No conversations yet."} onRetry={reload} />
      {!!rows.length && (
        <div className="surface overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Title</TableHead>
              <TableHead>Messages</TableHead>
              <TableHead>Last activity</TableHead>
              <TableHead className="w-12" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  <Link className="font-medium underline-offset-4 hover:underline" href={`/assistant?c=${c.id}`}>
                    {c.title ?? "Untitled conversation"}
                  </Link>
                </TableCell>
                <TableCell>{c.message_count ?? "—"}</TableCell>
                <TableCell>{fmtDateTime(c.updated_at)}</TableCell>
                <TableCell>
                  <Button variant="ghost" size="icon-sm" aria-label="Delete conversation" onClick={() => remove(c.id)}>
                    <Trash2 className="size-4" />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </div>
      )}
    </div>
  );
}
