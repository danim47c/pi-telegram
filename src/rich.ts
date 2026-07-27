export const RICH_MAX_CHARS = 32_768;
export const RICH_MAX_BLOCKS = 500;

function blockCount(markdown: string): number {
  return markdown.split(/\n\s*\n/).filter((value) => value.trim()).length;
}

function splitOversized(text: string, maxChars: number): string[] {
  const fenced = text.match(/^(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n?\1\s*$/);
  if (fenced) {
    const [, marker, info, content] = fenced; const open = `${marker}${info}\n`; const close = `\n${marker}`;
    const room = maxChars - open.length - close.length;
    if (room < 1) throw new Error("Rich Markdown limit is too small for fenced code");
    return splitOversized(content!, room).map((part) => `${open}${part}${close}`);
  }
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf("\n", maxChars);
    if (cut < Math.floor(maxChars / 2)) cut = maxChars;
    chunks.push(rest.slice(0, cut)); rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export function splitRichMarkdown(markdown: string, maxChars = RICH_MAX_CHARS, maxBlocks = RICH_MAX_BLOCKS): string[] {
  const normalized = markdown.trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n\s*\n/);
  const chunks: string[] = [];
  let current = ""; let count = 0;
  const flush = () => { if (current) chunks.push(current); current = ""; count = 0; };
  for (const block of blocks) {
    for (const part of splitOversized(block, maxChars)) {
      const next = current ? `${current}\n\n${part}` : part;
      if (current && (next.length > maxChars || count + blockCount(part) > maxBlocks)) flush();
      if (part.length > maxChars) throw new Error("Unable to split Rich Markdown within character limit");
      current = current ? `${current}\n\n${part}` : part;
      count += blockCount(part);
    }
  }
  flush(); return chunks;
}
