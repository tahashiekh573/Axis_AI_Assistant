"use client";

import { motion } from "framer-motion";
import { AlertCircle, Inbox, RotateCw, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/client/api";

/** Loading skeleton, error (with retry) or empty state for a data panel. Renders nothing when data is ready. */
export function DataState({
  loading, error, empty, emptyText, onRetry, icon: Icon = Inbox, rows = 3,
}: {
  loading: boolean;
  error: ApiError | null;
  empty?: boolean;
  emptyText?: string;
  onRetry?: () => void;
  icon?: LucideIcon;
  rows?: number;
}) {
  if (loading)
    return (
      <div className="space-y-2 py-2" role="status" aria-label="Loading">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-12 w-full rounded-lg" style={{ opacity: 1 - i * 0.2 }} />
        ))}
        <span className="sr-only">Loading…</span>
      </div>
    );
  if (error)
    return (
      <motion.div
        role="alert"
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
      >
        <AlertCircle className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">{error.message}</span>
        {onRetry && (
          <Button size="xs" variant="outline" onClick={onRetry}>
            <RotateCw className="size-3" aria-hidden /> Retry
          </Button>
        )}
      </motion.div>
    );
  if (empty)
    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed py-10 text-center text-sm text-muted-foreground"
      >
        <span className="flex size-10 items-center justify-center rounded-full bg-muted">
          <Icon className="size-5" aria-hidden />
        </span>
        <p className="max-w-sm px-4">{emptyText ?? "Nothing here yet."}</p>
      </motion.div>
    );
  return null;
}

/** Client-side text filter used by list pages (search box). */
export function matches(query: string, ...fields: Array<string | null | undefined>): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => (f ?? "").toLowerCase().includes(q));
}
