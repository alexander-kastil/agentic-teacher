// The files of the page in media/page, and the one way values get into its HTML. No vscode import: unit-testable with node:test.
import * as fs from "node:fs";
import * as path from "node:path";
import { escapeHtml } from "./logModel";

/** HTML as it is put on the page. Anything else a slot gets is escaped. */
export class Html {
  constructor(readonly text: string) {}
}

/** The one exception from escaping: HTML that is rendered and sanitized already, or a script or style of the page. */
export const raw = (text: string): Html => new Html(text);

export const join = (parts: Html[]): Html => raw(parts.map((part) => part.text).join(""));

/** Nothing: an empty slot. */
export const NONE = raw("");

export type Value = Html | Html[] | string | number | boolean | null | undefined;

const DIR = path.join(__dirname, "..", "..", "media", "page");

const files = new Map<string, string>();

/** A file of media/page. */
export function pageFile(name: string): string {
  let content = files.get(name);
  if (content === undefined) files.set(name, (content = fs.readFileSync(path.join(DIR, name), "utf8").replace(/\r\n/g, "\n")));
  return content;
}

let templates: Map<string, string> | undefined;

function template(id: string): string {
  templates ??= new Map(
    ["page.html", "class.html", "module.html", "icons.html"].flatMap((file) =>
      [...pageFile(file).matchAll(/<template id="([\w-]+)">([\s\S]*?)<\/template>/g)].map(
        ([, name, body]): [string, string] => [
          name,
          body
            .trim()
            .replace(/(>|\}\}|&#32;)\s*\n\s*(?=<|\{\{)/g, "$1")
            .replace(/\s*\n\s*/g, " ")
            // A space an editor must not trim away.
            .replace(/&#32;/g, " "),
        ],
      ),
    ),
  );
  const body = templates.get(id);
  if (body === undefined) throw new Error(`No template ${id}`);
  return body;
}

const text = (value: Value): string => {
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return join(value).text;
  return value === undefined || value === null || value === false ? "" : escapeHtml(String(value));
};

// An attribute whose whole value is one slot, or a slot anywhere else.
const SLOT = / (\??)([\w-]+)="\{\{(\w+)\}\}"|\{\{(\w+)\}\}/g;

/** The template `id` with its slots filled; a slot without an entry in `values` is a mistake. */
export function fill(id: string, values: Record<string, Value> = {}): Html {
  const value = (key: string): Value => {
    if (!(key in values)) throw new Error(`Template ${id} has no value for ${key}`);
    return values[key];
  };
  return raw(
    template(id).replace(SLOT, (_, boolean: string | undefined, attribute: string | undefined, whole: string | undefined, slot: string | undefined) => {
      if (slot !== undefined) return text(value(slot));
      const given = value(whole!);
      if (boolean) return given ? ` ${attribute}` : "";
      return given === undefined ? "" : ` ${attribute}="${text(given)}"`;
    }),
  );
}
