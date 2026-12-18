export type Step = {
  ref: string;
  tool: string;
  args: Record<string, unknown>;
  depends_on: string[];
  requires_approval: boolean;
  status: string;
  preview: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: { code: string; message: string; retryable: boolean } | null;
  attempts: number;
};

export type Plan = {
  id: string;
  conversation_id: string | null;
  turn_id: string;
  title: string;
  status: string;
  version: number;
  payload_hash: string;
  requires_approval: boolean;
  created_at: string | null;
  updated_at: string | null;
  steps: Step[];
};

export type ProviderInfo = { provider: string; model: string; live: boolean; reason: string; fallback: unknown };

export type Me = {
  user: { id: string; username: string; display_name: string; role: "admin" | "member" };
  clock: { mode: string; now: string; weekday: string; timezone: string };
  dev_tools_enabled: boolean;
  ai: ProviderInfo & { embedding: { provider: string; model: string; dimensions: number; live: boolean } };
};
