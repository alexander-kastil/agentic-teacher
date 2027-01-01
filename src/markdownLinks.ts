// The links of a markdown text, found and rewritten without touching code. No vscode import: unit-testable with node:test.

/** The new address of a relative link or image; null takes the link away and leaves its words, or the alt text of an image. */
export type Decide = (target: string, image: boolean) => string | null;

/** An address of its own, or a place on the same page: neither is ever rewritten. */
const OWN = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

const FENCE = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})/;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/;
const DEFINITION = /^ {0,3}\[(?!\^)([^\]\n]+)\]:[ \t]*(<[^>\n]*>|\S+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*\r?$/gm;

/** The text with every character of code and comments replaced by x, so that nothing is found in them. Same length, same lines. */
function mask(text: string): string {
  let fence = "";
  let inList = false;
  let blank = true;
  let indented = false;
  const blot = (s: string) => s.replace(/[^\r\n]/g, "x");

  const blocks = text.split("\n").map((line) => {
    const opening = FENCE.exec(line)?.[1];
    if (fence) {
      if (opening && opening[0] === fence[0] && opening.length >= fence.length && line.trim().endsWith(opening)) fence = "";
      return blot(line);
    }
    if (opening && !(opening[0] === "`" && line.slice(line.indexOf(opening) + opening.length).includes("`"))) {
      fence = opening;
      return blot(line);
    }
    const empty = !line.trim();
    const deep = /^(?: {4}|\t)/.test(line);
    indented = deep && !inList && (blank || indented);
    blank = empty;
    if (!empty && !deep) inList = LIST_ITEM.test(line);
    return indented ? blot(line) : line;
  });

  return blocks
    .join("\n")
    .replace(/<!--[\s\S]*?-->|<(pre|code)\b[^>]*>[\s\S]*?<\/\1>/gi, blot)
    .split(/(\n[ \t]*\r?\n)/)
    .map((paragraph) => paragraph.replace(/(?<![\\`])(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, blot))
    .join("");
}

const escapeAddress = (address: string) => address.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");

/** `(address "title")` from the opening bracket at `open`; undefined when there is none. */
function destination(masked: string, open: number): { from: number; to: number; end: number } | undefined {
  const rest = /^\([ \t]*(?:\r?\n[ \t]*)?/.exec(masked.slice(open))?.[0];
  if (!rest) return undefined;
  const from = open + rest.length;
  let to = from;
  if (masked[from] === "<") {
    to = masked.indexOf(">", from) + 1;
    if (!to) return undefined;
  } else {
    for (let depth = 0; to < masked.length && !/\s/.test(masked[to]); to++) {
      if (masked[to] === "(") depth++;
      else if (masked[to] === ")" && depth-- === 0) break;
    }
  }
  const tail = /^(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/.exec(masked.slice(to))?.[0];
  return tail ? { from, to, end: to + tail.length } : undefined;
}

function closing(masked: string, open: number, end: number): number {
  for (let i = open, depth = 0; i < end; i++) {
    if (masked[i] === "\\") i++;
    else if (masked[i] === "[") depth++;
    else if (masked[i] === "]" && --depth === 0) return i;
    else if (masked[i] === "\n" && /^[ \t]*\r?\n/.test(masked.slice(i + 1, i + 200))) return -1;
  }
  return -1;
}

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);

const unbracket = (address: string) => (address.startsWith("<") ? address.slice(1, -1) : address);

/** Rewrites every relative inline link, reference link, <a href> and <img src>. */
export function rewriteLinks(text: string, decide: Decide): string {
  const masked = mask(text);
  const answer = (target: string, image: boolean) => (!target || OWN.test(target) ? target : decide(target, image));

  const images = new Set<string>();
  for (const use of masked.matchAll(/!\[([^\]\n]*)\](?:\[([^\]\n]*)\])?/g)) images.add((use[2] || use[1]).toLowerCase());
  const definitions = new Map<string, { target: string; result: string | null }>();
  for (const found of masked.matchAll(DEFINITION)) {
    const label = found[1].toLowerCase();
    const target = unbracket(found[2]);
    if (!definitions.has(label)) definitions.set(label, { target, result: answer(target, images.has(label)) });
  }

  const render = (start: number, end: number): string => {
    let out = "";
    let done = start;
    const put = (from: number, to: number, value: string) => {
      out += text.slice(done, from) + value;
      done = to;
    };

    for (let i = start; i < end; i++) {
      const at = masked[i];
      if (at === "\\") {
        i++;
        continue;
      }
      if ((i === 0 || masked[i - 1] === "\n") && at !== "\n") {
        const line = masked.slice(i, (masked.indexOf("\n", i) + 1 || masked.length + 1) - 1);
        DEFINITION.lastIndex = 0;
        const found = DEFINITION.exec(line);
        if (found && found.index === 0) {
          const { target, result } = definitions.get(found[1].toLowerCase())!;
          const full = i + line.length + (masked[i + line.length] === "\n" ? 1 : 0);
          if (result === null) put(i, full, "");
          else if (result !== target) {
            const from = i + line.indexOf(found[2], line.indexOf("]:") + 2);
            put(from, from + found[2].length, escapeAddress(result));
          }
          i += line.length - 1;
          continue;
        }
      }
      if (at === "[") {
        const close = closing(masked, i, end);
        if (close < 0) continue;
        const image = masked[i - 1] === "!" && masked[i - 2] !== "\\";
        const begin = image ? i - 1 : i;
        const words = () => render(i + 1, close);
        if (masked[close + 1] === "(") {
          const link = destination(masked, close + 1);
          if (!link) continue;
          const raw = text.slice(link.from, link.to);
          const target = unbracket(raw);
          const result = answer(target, image);
          if (result === null) put(begin, link.end, words());
          else {
            const address = result === target ? raw : escapeAddress(result);
            put(i + 1, link.end, `${words()}${text.slice(close, link.from)}${address}${text.slice(link.to, link.end)}`);
          }
          i = link.end - 1;
          continue;
        }
        const second = masked[close + 1] === "[" ? closing(masked, close + 1, end) : -1;
        const named = second < 0 ? "" : masked.slice(close + 2, second);
        const definition = definitions.get((named || masked.slice(i + 1, close)).toLowerCase());
        if (definition?.result === null) {
          put(begin, second < 0 ? close + 1 : second + 1, words());
          i = (second < 0 ? close : second);
        } else if (second >= 0 && definition) i = second;
        continue;
      }
      if (at !== "<") continue;
      const tag = /^<(a|img)\b(?:"[^"]*"|'[^']*'|[^'">])*>/i.exec(masked.slice(i, end));
      if (!tag) continue;
      const source = text.slice(i, i + tag[0].length);
      const image = tag[1].toLowerCase() === "img";
      const found = attribute(source, image ? "src" : "href");
      const target = found?.[2] ?? found?.[3];
      const result = target === undefined ? undefined : answer(target, image);
      let after = i + tag[0].length;
      if (result === null) {
        if (image) put(i, after, attribute(source, "alt")?.slice(2).find((v) => v !== undefined) ?? "");
        else {
          const close = /<\/a\s*>/i.exec(masked.slice(after, end));
          const until = close ? after + close.index : after;
          put(i, close ? until + close[0].length : after, render(after, until));
          after = close ? until + close[0].length : after;
        }
      } else if (result !== undefined && result !== target) {
        put(i, after, source.replace(found![1], () => `"${escapeAddress(result).replace(/"/g, "%22")}"`));
      }
      i = after - 1;
    }
    return out + text.slice(done, end);
  };

  return render(0, text.length);
}

/** The relative links of a text in their order, and the text with each of them reduced to its words. */
export function readLinks(text: string): { targets: Array<{ target: string; image: boolean }>; words: string } {
  const targets: Array<{ target: string; image: boolean }> = [];
  rewriteLinks(text, (target, image) => {
    targets.push({ target, image });
    return target;
  });
  return { targets, words: rewriteLinks(text, () => null) };
}
