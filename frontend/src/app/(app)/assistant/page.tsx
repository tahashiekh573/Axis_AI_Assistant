import { randomUUID } from "node:crypto";
import type { UIMessage } from "ai";
import { AssistantChat } from "@/components/app/assistant-chat";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { requireSession } from "@/lib/server/session";

type StoredMessage = { id: string; role: "user" | "assistant"; content_text: string; parts: UIMessage["parts"] | null };

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const valid = c && /^[0-9a-f-]{36}$/i.test(c);
  let messages: UIMessage[] = [];
  let title: string | null = null;
  if (valid) {
    const { token } = await requireSession();
    try {
      const conv = await backendFetch<{ title: string | null; messages: StoredMessage[] }>(`/conversations/${c}`, { auth: { token } });
      title = conv.title;
      messages = conv.messages.map((m) => ({
        id: m.id,
        role: m.role,
        parts: m.parts?.length ? m.parts : [{ type: "text", text: m.content_text }],
      }));
    } catch (err) {
      // 404 = not yours or not created yet (a brand-new chat id): start empty.
      if (!(err instanceof BackendError && err.status === 404)) throw err;
    }
  }
  const id = valid ? c! : randomUUID();
  return <AssistantChat key={id} conversationId={id} initialMessages={messages} title={title} />;
}
