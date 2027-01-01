// What the tests read a page with: a small parser for the HTML the extension writes itself, and for its CSS rules.
// It asks for elements, texts, roles and messages, so that a test does not depend on how the markup is nested or spaced.
import * as assert from "node:assert/strict";

export interface El {
  tag: string;
  attrs: Record<string, string>;
  children: Array<El | string>;
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "wbr"]);
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };
const decode = (text: string) => text.replace(/&(?:#(\d+)|(amp|lt|gt|quot));/g, (_, code, name) => (code ? String.fromCodePoint(Number(code)) : NAMED[name]));

const TOKEN = /<!--[\s\S]*?-->|<![^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** The document or fragment as a tree under one root element. Elements that are not closed as they were opened fail. */
export function parse(html: string): El {
  const root: El = { tag: "", attrs: {}, children: [] };
  const open = [root];
  let done = 0;
  const text = (to: number) => {
    if (to > done) open[open.length - 1].children.push(decode(html.slice(done, to)));
  };
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(html); match; match = TOKEN.exec(html)) {
    const [all, closed, opened, attributes, selfClosed] = match;
    text(match.index);
    done = match.index + all.length;
    if (closed) {
      // As a browser does it: a paragraph ends with the element around it.
      if (closed !== "p" && open[open.length - 1].tag === "p") open.pop();
      assert.equal(open.pop()?.tag, closed, `</${closed}> closes what is open`);
    }
    else if (opened) {
      const element: El = { tag: opened, attrs: {}, children: [] };
      for (const [, name, a, b, c] of attributes.matchAll(ATTRIBUTE)) element.attrs[name] = decode(a ?? b ?? c ?? "");
      open[open.length - 1].children.push(element);
      if (opened === "script" || opened === "style") {
        const end = html.indexOf(`</${opened}>`, done);
        element.children.push(html.slice(done, end));
        done = TOKEN.lastIndex = end + opened.length + 3;
      } else if (!selfClosed && !VOID.has(opened)) open.push(element);
    }
  }
  text(html.length);
  assert.equal(open.length, 1, `left open: ${open.map((e) => e.tag).join(" ")}`);
  return root;
}

export const elements = (el: El): El[] => el.children.filter((c): c is El => typeof c !== "string");

const below = (el: El): El[] => elements(el).flatMap((child) => [child, ...below(child)]);

/** One step of a selector: tag, .class, #id, [attribute] and [attribute=value], in any combination. */
function matches(el: El, step: string): boolean {
  const classes = (el.attrs.class ?? "").split(/\s+/);
  return [...step.matchAll(/\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:=["']?([^\]"']*)["']?)?\]|([\w-]+)/g)].every(([, cls, id, attr, value, tag]) => {
    if (cls) return classes.includes(cls);
    if (id) return el.attrs.id === id;
    if (attr) return value === undefined ? attr in el.attrs : el.attrs[attr] === value;
    return el.tag === tag;
  });
}

/** Like querySelectorAll, with the descendant combinator only, in page order. */
export function all(root: El, selector: string): El[] {
  const steps = selector.match(/(?:\[[^\]]*\]|[^\s[])+/g)!;
  const found = new Set<El>();
  const walk = (el: El, at: number) => {
    for (const child of elements(el)) {
      const hit = matches(child, steps[at]);
      if (hit && at === steps.length - 1) found.add(child);
      walk(child, at);
      if (hit && at < steps.length - 1) walk(child, at + 1);
    }
  };
  walk(root, 0);
  return below(root).filter((el) => found.has(el));
}

/** The only element of a selector. */
export function one(root: El, selector: string): El {
  const found = all(root, selector);
  assert.equal(found.length, 1, `one element for ${selector}`);
  return found[0];
}

export const text = (el: El): string => el.children.map((c) => (typeof c === "string" ? c : text(c))).join("");

export const texts = (root: El, selector: string): string[] => all(root, selector).map(text);

export const hasClass = (el: El, name: string): boolean => (el.attrs.class ?? "").split(/\s+/).includes(name);

/** What a press on the element sends. */
export const message = (el: El): unknown => JSON.parse(el.attrs["data-msg"] ?? assert.fail(`${el.tag} sends nothing`));

/** The declarations a style sheet gives exactly this selector, outside of media queries too. */
export function declarations(css: string, selector: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(",").some((s) => s.trim() === selector)) continue;
    for (const declaration of body.split(";")) {
      const colon = declaration.indexOf(":");
      if (colon > 0) found[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim();
    }
  }
  return found;
}
