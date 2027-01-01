// The HTML of the full page classes view, from the files in media/page. No vscode import: unit-testable with node:test.
import { resolveMediaUrl } from "./classClient";
import { ClassView, ModuleView, SetupView, classView, moduleView, setupView, titleBar } from "./classViews";
import { escapeHtml } from "./logModel";
import { Html, NONE, fill, join, pageFile, raw } from "./template";
import { blockText } from "./textBlocks";

export interface ClassCard {
  id?: string;
  title: string;
  image?: string;
}

/** The signed-in user. The server does not always say who that is. */
export interface Account {
  name?: string;
}

export type PageState =
  | { kind: "signedOut" }
  /** `back` names the level above on the class and module pages. */
  | { kind: "loading"; account?: Account; back?: string }
  /** `text` is the whole sentence where it is not the list's. */
  | { kind: "error"; message: string; account?: Account; back?: string; text?: string }
  | { kind: "classes"; classes: ClassCard[]; account?: Account }
  /** `server` is where the images of a page's texts may come from, besides https. */
  | { kind: "class"; view: ClassView; back: string; server: string; account?: Account }
  | { kind: "setup"; view: SetupView; server: string; account?: Account }
  | { kind: "module"; view: ModuleView; back: string; server: string; account?: Account };

/** The address a class image is loaded from, or nothing when the class has none that can be loaded. */
export function classImage(serverUrl: string, imageUrl: string | null | undefined): string | undefined {
  if (!imageUrl) return undefined;
  try {
    const url = new URL(resolveMediaUrl(serverUrl, imageUrl));
    return /^https?:\/\/[a-z0-9.\-:[\]_]+$/i.test(url.origin) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function card({ id, title, image }: ClassCard, mark: string): Html {
  return fill("card", {
    role: id ? "button" : undefined,
    message: id ? JSON.stringify({ type: "class", id }) : undefined,
    missing: image ? "" : " missing",
    picture: image ? fill("card-image", { src: image, alt: title }) : NONE,
    mark: raw(mark.replace("<svg ", () => `<svg role="img" aria-label="${escapeHtml(title)}" `)),
    title,
  });
}

function accountRow({ name }: Account): Html {
  return fill("account", { user: name ? fill("user", { name }) : NONE });
}

function content(state: PageState, mark: string): Html {
  switch (state.kind) {
    case "loading":
      // The web pages show a pulsing card without words.
      return state.back ? join([titleBar(state.back), fill("busy")]) : fill("loading");
    case "signedOut":
      return fill("signed-out");
    case "error": {
      const error = fill("error", { text: state.text ?? `Could not load My Learnings: ${state.message}` });
      return state.back ? join([titleBar(state.back), error]) : error;
    }
    case "class":
      return raw(classView(state.view, state.back));
    case "setup":
      return raw(setupView(state.view));
    case "module":
      return raw(moduleView(state.view, state.back));
    case "classes":
      return state.classes.length === 0 ? fill("empty") : fill("grid", { cards: state.classes.map((c) => card(c, mark)) });
  }
}

/**
 * One whole page per state. Images may only come from the servers the shown classes name. A page with a text of the server
 * allows inline styles, which the SVG of a Mermaid diagram is made of; authored styles are gone by then, scripts need the nonce.
 */
export function renderClassesPage(state: PageState, nonce: string, mark: string, mermaidSrc?: string): string {
  const origins = state.kind === "classes" ? [...new Set(state.classes.flatMap((c) => (c.image ? [new URL(c.image).origin] : [])))] : [];
  if ("server" in state) origins.push(new URL(state.server).origin, "https:");
  const text = "server" in state;
  const row = state.kind !== "signedOut" && state.account ? accountRow(state.account) : NONE;
  const script = [pageFile("page.js"), pageFile("tooltip.js"), ...(text ? [`const blockText = ${blockText};`, pageFile("blocks.js")] : [])];
  return fill("page", {
    styleSource: raw(text ? "'unsafe-inline'" : `'nonce-${nonce}'`),
    nonce,
    images: origins.length > 0 ? ` img-src ${origins.join(" ")};` : "",
    style: raw(["page.css", "blocks.css", "tooltip.css"].map(pageFile).join("")),
    headScript: raw(pageFile("images.js")),
    body: join([row, content(state, mark)]),
    mermaid: text ? (mermaidSrc ?? "") : undefined,
    script: raw(script.join("\n")),
  }).text;
}
