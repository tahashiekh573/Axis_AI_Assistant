import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app/app-shell";
import { resolveEmbeddingSpace, resolveProvider, selectedProvider } from "@/lib/ai/providers/manager";
import { BackendError } from "@/lib/server/backend";
import { requireSession } from "@/lib/server/session";
import type { Me } from "@/lib/client/types";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  let me: Me;
  try {
    const { me: m } = await requireSession();
    const resolved = resolveProvider(await selectedProvider());
    const space = resolveEmbeddingSpace();
    me = {
      ...m,
      ai: {
        provider: resolved.provider, model: resolved.model, live: resolved.live, reason: resolved.reason, fallback: resolved.fallback,
        embedding: { provider: space.provider, model: space.model, dimensions: space.dimensions, live: space.live },
      },
    };
  } catch (err) {
    if (err instanceof BackendError && err.status === 401) redirect("/login");
    throw err;
  }
  return <AppShell me={me}>{children}</AppShell>;
}
