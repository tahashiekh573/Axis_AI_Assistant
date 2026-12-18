"use client";

/**
 * Minimal, safe Markdown for assistant replies: paragraphs, headings, bullet/numbered lists,
 * fenced code, inline code, bold, italic and http(s) links. It builds React elements only (no
 * innerHTML), so model output can never inject markup or script; other URL schemes stay text.
 */
import { Fragment, type ReactNode } from "react";

const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\s]+\))/g;

export function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function inline(text: string, key: string): ReactNode[] {
  return text.split(INLINE).map((tok, i) => {
    const k = `${key}-${i}`;
    if (!tok) return null;
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2)
      return <code key={k} className="rounded bg-foreground/[0.07] px-1 py-0.5 font-mono text-[0.85em]">{tok.slice(1, -1)}</code>;
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) return <strong key={k} className="font-semibold">{tok.slice(2, -2)}</strong>;
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) return <em key={k}>{tok.slice(1, -1)}</em>;
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
    if (link) {
      const href = safeHref(link[2]);
      return href ? (
        <a key={k} href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline underline-offset-2">
          {link[1]}
        </a>
      ) : (
        <Fragment key={k}>{tok}</Fragment>
      );
    }
    return <Fragment key={k}>{tok}</Fragment>;
  });
}

type Block =
  | { kind: "code"; lang: string; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "p"; text: string };

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join("\n") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^```\s*([\w-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      blocks.push({ kind: "code", lang: fence[1], text: body.join("\n") });
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ kind: "heading", level: h[1].length, text: h[2] });
      continue;
    }
    const li = /^\s*([-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const kind = /\d/.test(li[1]) ? "ol" : "ul";
      const last = blocks[blocks.length - 1];
      if (last && last.kind === kind) last.items.push(li[2]);
      else blocks.push({ kind, items: [li[2]] });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="space-y-2 text-sm leading-relaxed [&>*:first-child]:mt-0">
      {parseBlocks(text).map((b, i) => {
        const k = `b${i}`;
        switch (b.kind) {
          case "code":
            return (
              <pre key={k} className="overflow-x-auto rounded-lg border bg-background/70 p-3 font-mono text-xs leading-relaxed">
                <code>{b.text}</code>
              </pre>
            );
          case "heading":
            return <p key={k} className="mt-3 font-semibold">{inline(b.text, k)}</p>;
          case "ul":
            return (
              <ul key={k} className="list-disc space-y-1 pl-5 marker:text-muted-foreground">
                {b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}
              </ul>
            );
          case "ol":
            return (
              <ol key={k} className="list-decimal space-y-1 pl-5 marker:text-muted-foreground">
                {b.items.map((it, j) => <li key={j}>{inline(it, `${k}-${j}`)}</li>)}
              </ol>
            );
          default:
            return <p key={k} className="whitespace-pre-wrap break-words">{inline(b.text, k)}</p>;
        }
      })}
    </div>
  );
}
