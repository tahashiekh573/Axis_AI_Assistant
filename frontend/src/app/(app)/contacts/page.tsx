"use client";

import { useMemo, useState } from "react";
import { ArrowDownAZ, ArrowUpAZ, Contact as ContactIcon, Plus } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app/app-shell";
import { DataState, matches } from "@/components/app/data-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, ApiError, useApi } from "@/lib/client/api";

type Contact = { id: string; name: string; email: string | null; phone: string | null; company: string | null; title: string | null; website: string | null; type: string; source: string | null };

function AddContact({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: "", email: "", phone: "", company: "", title: "", contact_type: "external" });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setErr(null);
    try {
      const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() || null]).filter(([, v]) => v !== null));
      await api("contacts", { body });
      toast.success("Contact saved.");
      setOpen(false);
      setF({ name: "", email: "", phone: "", company: "", title: "", contact_type: "external" });
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not save.");
    }
  }
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus className="size-4" /> Add contact
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add contact</DialogTitle>
            <DialogDescription>Duplicates (same email) are rejected by the server.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            {(["name", "email", "phone", "company", "title"] as const).map((k) => (
              <div key={k} className="space-y-1">
                <Label htmlFor={`c-${k}`} className="capitalize">{k}</Label>
                <Input id={`c-${k}`} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
              </div>
            ))}
            <div className="space-y-1">
              <Label htmlFor="c-type">Type</Label>
              <select id="c-type" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={f.contact_type} onChange={(e) => setF({ ...f, contact_type: e.target.value })}>
                <option value="external">External</option>
                <option value="internal">Internal</option>
              </select>
            </div>
            {err && <p className="text-sm text-destructive">{err}</p>}
          </div>
          <DialogFooter>
            <Button onClick={save} disabled={!f.name.trim()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default function ContactsPage() {
  const { data, error, loading, reload } = useApi<{ contacts: Contact[] }>("contacts");
  const [q, setQ] = useState("");
  const [type, setType] = useState("all");
  const [asc, setAsc] = useState(true);
  const rows = useMemo(() => {
    return (data?.contacts ?? [])
      .filter((c) => matches(q, c.name, c.email, c.company, c.title) && (type === "all" || c.type === type))
      .sort((a, b) => (asc ? 1 : -1) * a.name.localeCompare(b.name));
  }, [data, q, type, asc]);
  return (
    <div className="mx-auto max-w-5xl p-6">
      <PageHeader icon={ContactIcon} title="Contacts" description="Your own contacts only. Other users' contacts are never visible." actions={<AddContact onDone={reload} />} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input placeholder="Filter by name, email or company" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-sm" aria-label="Filter contacts" />
        <select aria-label="Contact type" className="h-9 rounded-md border bg-background px-2 text-sm" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="all">All types</option>
          <option value="internal">Internal</option>
          <option value="external">External</option>
        </select>
        <Button variant="outline" size="sm" onClick={() => setAsc(!asc)} aria-label={asc ? "Sort Z to A" : "Sort A to Z"}>
          {asc ? <ArrowDownAZ className="size-4" /> : <ArrowUpAZ className="size-4" />} Name
        </Button>
        {data && <span className="text-xs text-muted-foreground">{rows.length} of {data.contacts.length}</span>}
      </div>
      <DataState loading={loading} error={error} empty={!rows.length} emptyText="No contacts match." onRetry={reload} />
      {!loading && !error && rows.length > 0 && (
        <div className="surface overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Phone</TableHead>
              <TableHead>Company / title</TableHead>
              <TableHead>Type</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((c) => (
              <TableRow key={c.id}>
                <TableCell className="font-medium">{c.name}</TableCell>
                <TableCell>{c.email ?? "—"}</TableCell>
                <TableCell>{c.phone ?? "—"}</TableCell>
                <TableCell>{[c.company, c.title].filter(Boolean).join(" · ") || "—"}</TableCell>
                <TableCell>
                  <Badge variant={c.type === "internal" ? "secondary" : "outline"}>{c.type}</Badge>
                  {c.source === "business_card" && <Badge variant="outline" className="ml-1">card</Badge>}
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
