"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Save, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError } from "@/lib/client/api";

export type Extraction = {
  id: string;
  provider: string;
  model: string;
  status: string;
  fields: Record<string, { value: string | null; model_reported_certainty: string | null; evidence: string | null; user_verified?: boolean }> & {
    other_visible_text?: string[];
  };
  validation: Record<string, { status: "valid" | "missing" | "invalid" | "uncertain"; message: string | null }>;
  duplicates: Array<{ contact: { id: string; name: string; email: string | null }; match: string; strength: string }>;
  fields_needing_review: string[];
  saved_contact_id: string | null;
  certainty_note: string;
};

const FIELDS: Array<[string, string]> = [
  ["full_name", "Name"],
  ["company", "Company"],
  ["job_title", "Job title"],
  ["email", "Email"],
  ["phone", "Phone"],
  ["website", "Website"],
];

const STATUS_BADGE: Record<string, { label: string; variant: "secondary" | "outline" | "destructive" | "default" }> = {
  valid: { label: "ok", variant: "secondary" },
  missing: { label: "not on card", variant: "outline" },
  invalid: { label: "invalid", variant: "destructive" },
  uncertain: { label: "check", variant: "default" },
};

/**
 * Review step for a business-card extraction. The user can correct fields, then either
 * save the contact directly or attach the reviewed card to a chat message so the assistant
 * can plan follow-ups (contact + draft + reminder) — which still go through the action plan.
 */
export function CardReview({
  initial,
  onAttach,
  onDismiss,
}: {
  initial: Extraction;
  onAttach?: (e: Extraction) => void;
  onDismiss?: () => void;
}) {
  const [ext, setExt] = useState(initial);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(FIELDS.map(([k]) => [k, initial.fields[k]?.value ?? ""])),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const dirty = FIELDS.some(([k]) => (ext.fields[k]?.value ?? "") !== values[k]);

  async function saveCorrections(): Promise<Extraction | null> {
    const corrections: Record<string, string | null> = {};
    for (const [k] of FIELDS) if ((ext.fields[k]?.value ?? "") !== values[k]) corrections[k] = values[k].trim() || null;
    if (!Object.keys(corrections).length) return ext;
    setBusy("correct");
    try {
      const e = await api<Extraction>(`card-extractions/${ext.id}`, { method: "PATCH", body: { corrections } });
      setExt(e);
      setValues(Object.fromEntries(FIELDS.map(([k]) => [k, e.fields[k]?.value ?? ""])));
      return e;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save corrections.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function saveContact() {
    const e = await saveCorrections();
    if (!e) return;
    setBusy("save");
    try {
      const r = await api<{ contact: { id: string; name: string }; extraction: Extraction }>(`card-extractions/${e.id}/save-contact`, {
        body: { contact_type: "external" },
      });
      toast.success(`Saved ${r.contact.name}.`);
      setExt(r.extraction);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save contact.");
    } finally {
      setBusy(null);
    }
  }

  async function attach() {
    const e = await saveCorrections();
    if (e && onAttach) onAttach(e);
  }

  return (
    <Card data-testid="card-review">
      <CardHeader className="pb-2">
        <div className="flex items-center gap-2">
          <CardTitle className="text-base">Business card — review before saving</CardTitle>
          {onDismiss && (
            <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="Dismiss" onClick={onDismiss}>
              <X className="size-4" />
            </Button>
          )}
        </div>
        <CardDescription>
          Read by {ext.provider} / {ext.model}. Fields not printed on the card are left empty — nothing is guessed. {ext.certainty_note}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          {FIELDS.map(([k, label]) => {
            const v = ext.validation[k];
            const badge = STATUS_BADGE[v?.status ?? "missing"];
            return (
              <div key={k} className="space-y-1">
                <div className="flex items-center gap-2">
                  <Label htmlFor={`card-${k}`}>{label}</Label>
                  <Badge variant={badge.variant} className="text-[10px]">
                    {ext.fields[k]?.user_verified ? "corrected" : badge.label}
                  </Badge>
                </div>
                <Input
                  id={`card-${k}`}
                  value={values[k]}
                  placeholder={v?.status === "missing" ? "Not on card" : ""}
                  aria-invalid={v?.status === "invalid"}
                  onChange={(e) => setValues({ ...values, [k]: e.target.value })}
                />
                {v?.message && v.status !== "missing" && <p className="text-xs text-muted-foreground">{v.message}</p>}
              </div>
            );
          })}
        </div>
        {ext.duplicates.length > 0 && (
          <div className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm" role="alert">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
            <div>
              Possible duplicate:{" "}
              {ext.duplicates.map((d) => `${d.contact.name}${d.contact.email ? ` <${d.contact.email}>` : ""} (${d.match.replace(/_/g, " ")}, ${d.strength})`).join("; ")}
            </div>
          </div>
        )}
        {ext.status === "saved" || ext.saved_contact_id ? (
          <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="size-4" /> Saved as a contact.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {onAttach && (
              <Button size="sm" onClick={attach} disabled={!!busy}>
                {busy === "correct" && <Loader2 className="size-4 animate-spin" />} Use in chat
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={saveContact} disabled={!!busy}>
              {busy === "save" ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Save contact now
            </Button>
            {dirty && (
              <Button size="sm" variant="ghost" onClick={saveCorrections} disabled={!!busy}>
                Save corrections
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
