/**
 * Embeds every document chunk (all users) that is missing a vector in the configured
 * embedding space. Uses the internal service token; run after seeding or after changing
 * EMBEDDING_PROVIDER. Makes live embedding calls when a provider key is configured.
 *
 *   npm run kb:index
 */
import path from "node:path";
import { loadEnvConfig } from "@next/env";

loadEnvConfig(path.resolve(__dirname, "..", ".."), true, { info: () => {}, error: console.error }, true);

async function main() {
  const { indexPendingChunks } = await import("../src/lib/ai/embeddings");
  const { space, stored } = await indexPendingChunks({ internal: true });
  console.log(`Embedding space ${space.provider}/${space.model} (${space.dimensions} dims${space.live ? "" : ", MOCK"}): stored ${stored} new vector(s).`);
}

main().catch((err) => {
  console.error("Indexing failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
