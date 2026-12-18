import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, parseBlocks, safeHref } from "./markdown";

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe("Markdown", () => {
  it("renders lists, bold, code and fenced blocks", () => {
    const out = html("Plan:\n- **Meeting** at `14:00`\n- Reminder\n\n1. first\n2. second\n\n```\nconst x = 1;\n```");
    expect(out).toContain("<ul");
    expect(out).toContain("<strong");
    expect(out).toContain("<code");
    expect(out).toContain("<ol");
    expect(out).toContain("const x = 1;");
    expect(parseBlocks("a\n\nb")).toHaveLength(2);
  });

  it("never emits model-supplied HTML or script", () => {
    const out = html('<script>alert(1)</script> <img src=x onerror="alert(2)"> **ok**');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;script&gt;");
  });

  it("links only http(s) URLs", () => {
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,hi")).toBeNull();
    expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
    const out = html("[bad](javascript:alert(1)) [good](https://example.com)");
    expect(out).not.toContain('href="javascript');
    expect(out).toContain('href="https://example.com/"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
  });
});
