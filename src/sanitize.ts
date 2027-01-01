// Server text as HTML. The result is built tag by tag from an allow list; everything else is dropped or shown as text.

const TAGS = new Set(
  "a abbr b blockquote br code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img input kbd li mark ol p pre s small span strong sub summary sup table tbody td tfoot th thead tr u ul".split(" "),
);
/** Their content is no text of the page. */
const HIDDEN = /<(script|style|template|iframe|noscript|textarea|title)\b[^>]*>[\s\S]*?(<\/\1\s*>|$)/gi;
const ATTRIBUTES = new Set(["alt", "class", "colspan", "rowspan", "align", "start", "open", "checked"]);
const TAG = /<!--[\s\S]*?(?:-->|$)|<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const quoted = (value: string) => value.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface Addresses {
  /** The server a path starting with / belongs to. */
  server: string;
  /** What a relative address is relative to; without it such an address is dropped. */
  base?: string;
  /** The media folder of the class, which a picture path starting with / is under, as the server's import reads it. */
  root?: string;
}

function address(written: string, { server, base, root }: Addresses, link: boolean): string | undefined {
  const plain = written.replace(/&amp;/g, "&");
  const value = link ? plain : plain.replace(/\\|%5C/gi, "/");
  if (/^https?:\/\//i.test(value) || (link && /^mailto:/i.test(value))) return value;
  if (value.startsWith("//")) return undefined;
  if (value.startsWith("/")) {
    const ofClass = /^\/media\/classes\/[^/]+\//.exec(value);
    if (root && ofClass) return root + value.slice(ofClass[0].length);
    if (root && !link && !value.startsWith("/media/")) return root + value.slice(1);
    return server + value;
  }
  // A scheme, or an entity that could hide one.
  if (!base || value.startsWith("#") || /^[^/?#]*(:|&#|&[a-z]+;)/i.test(value)) return undefined;
  return URL.canParse(value, base) ? new URL(value, base).href : undefined;
}

export function sanitizeHtml(html: string, addresses: Addresses): string {
  const source = html.replace(HIDDEN, "");
  let out = "";
  let done = 0;
  const text = (to: number) => source.slice(done, to).replace(/</g, "&lt;");
  for (const match of source.matchAll(TAG)) {
    out += text(match.index);
    done = match.index + match[0].length;
    const tag = match[1]?.toLowerCase();
    if (!tag || !TAGS.has(tag)) continue;
    if (match[0].startsWith("</")) {
      out += `</${tag}>`;
      continue;
    }
    const kept: string[] = [];
    for (const [, rawName, a, b, c] of match[2].matchAll(ATTRIBUTE)) {
      const name = rawName.toLowerCase();
      const value = a ?? b ?? c ?? "";
      if (ATTRIBUTES.has(name)) kept.push(`${name}="${quoted(value)}"`);
      else if ((name === "href" && tag === "a") || (name === "src" && tag === "img")) {
        const url = address(value, addresses, name === "href");
        if (url) kept.push(`${name}="${quoted(url.replace(/&/g, "&amp;"))}"`);
      }
    }
    // A picture without an address would show as a broken one.
    if (tag === "img" && !kept.some((attribute) => attribute.startsWith("src="))) continue;
    // The only box is the one of a task list, which nobody ticks.
    if (tag === "input") kept.push('type="checkbox"', "disabled");
    out += `<${[tag, ...kept].join(" ")}>`;
  }
  return out + text(source.length);
}
