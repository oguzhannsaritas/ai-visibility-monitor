import { randomUUID } from "node:crypto";
import type { Entity, Mention } from "./types.ts";

export const EXTRACTOR_VERSION = "tr-alias-v1";
// Match on normalized graphemes, but store JS UTF-16 offsets into the original answer.
const seg = new Intl.Segmenter("tr", { granularity: "grapheme" });
const fold = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/i\u0307/gu, "i")
    .replace(/ı/gu, "i");
const word = (s: string) => /[\p{L}\p{N}\p{M}_]/u.test(s);
const rankRE = /^\s*(?:\*{1,2})?(\d{1,3})[.)]\s+/u;
export function analyze(text: string, entities: Entity[]) {
  const starts: number[] = [],
    ends: number[] = [];
  let folded = "";
  for (const g of seg.segment(text)) {
    const f = fold(g.segment);
    folded += f;
    for (let i = 0; i < f.length; i++) {
      starts.push(g.index);
      ends.push(g.index + g.segment.length);
    }
  }
  const lines: {
    start: number;
    end: number;
    rank: number | null;
    category: string | null;
  }[] = [];
  let offset = 0,
    category: string | null = null;
  for (const line of text.split("\n")) {
    const head = /^#{1,4}\s+(.+)$/u.exec(line);
    if (head) category = head[1].trim();
    const m = rankRE.exec(line);
    lines.push({
      start: offset,
      end: offset + line.length,
      rank: m && Number(m[1]) > 0 ? Number(m[1]) : null,
      category,
    });
    offset += line.length + 1;
  }
  const mentions: Mention[] = [];
  for (const entity of entities) {
    const occupied: { a: number; b: number }[] = [];
    const keys = [
      ...new Set([entity.name, ...entity.aliases].map(fold).filter(Boolean)),
    ].sort((a, b) => b.length - a.length);
    for (const key of keys) {
      let cursor = 0;
      for (;;) {
        const at = folded.indexOf(key, cursor);
        if (at < 0) break;
        cursor = at + Math.max(key.length, 1);
        const last = at + key.length;
        const before = folded.slice(0, at).match(/.$/su)?.[0] ?? "",
          after = folded.slice(last).match(/^./su)?.[0] ?? "";
        const a = starts[at],
          b = ends[last - 1];
        if (
          (at > 0 && starts[at - 1] === a) ||
          (last < starts.length && ends[last] === b) ||
          word(before) ||
          word(after) ||
          occupied.some((o) => a < o.b && b > o.a)
        )
          continue;
        const ln = lines.find((x) => x.start <= a && a <= x.end);
        occupied.push({ a, b });
        mentions.push({
          id: randomUUID(),
          entityId: entity.id,
          name: entity.name,
          alias: text.slice(a, b),
          start: a,
          end: b,
          snippet: text.slice(
            Math.max(0, a - 42),
            Math.min(text.length, b + 48),
          ),
          rank:
            ln?.rank != null &&
            /^\s*(?:\*{1,2})?\d{1,3}[.)]\s+(?:[*_`\[])*$/u.test(
              text.slice(ln.start, a),
            )
              ? ln.rank
              : null,
          category: ln?.category ?? null,
        });
      }
    }
  }
  return {
    mentions: mentions.sort((a, b) => a.start - b.start),
    rankable: lines.some((l) => l.rank !== null),
  };
}
