import { describe, expect, it } from "vitest";
import fixture from "@/test/fixtures/hash_embed_python.json";
import { mockEmbedding } from "./mock";

describe("mock embedding", () => {
  it("is identical to the Python test fixture (same vectors on both sides)", () => {
    for (const { text, vector } of fixture as Array<{ text: string; vector: number[] }>) {
      const v = mockEmbedding(text);
      expect(v).toHaveLength(256);
      v.forEach((x, i) => expect(x).toBeCloseTo(vector[i], 12));
    }
  });
});
