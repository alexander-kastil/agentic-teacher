// The class page, the setup guide and the module page inside My Learnings, from the templates in media/page.
// No vscode import: unit-testable with node:test. Values named *Html are rendered and sanitized already.
import type { DemoSummary, ModuleSummary } from "./classClient";
import { ASSETS_LABEL, Choice, Resources, Section, chosenSection, downloadLabels, downloadWords, isPair, railCount, railEntries, shownSections } from "./resources";
import { Html, NONE, fill, join, raw } from "./template";
import { named, tip } from "./tooltip";

export interface ClassView {
  title: string;
  language?: string;
  tags: string[];
  level?: string | null;
  descriptionHtml: string;
  image?: string;
  audienceHtml: string[];
  prerequisitesHtml: string[];
  setup: Array<{ number: number; title: string; guide: boolean }>;
  facts: Array<{ value: string | number | null; label: string; tooltip?: string }>;
  modules: ModuleSummary[];
  quiz?: { questionCount: number; url?: string };
}

export interface SetupView {
  title: string;
  contentHtml: string;
  downloads: Array<{ label: string; url: string }>;
}

export interface ModuleView {
  title: string;
  sequence: number;
  moduleId: string;
  resources: Resources;
  /** False for a module the person has without its class, which has no class page to open. */
  classPage: boolean;
  assets: boolean;
  /** The pane is collapsed to its rail. */
  collapsed?: boolean;
  shown: Shown;
}

/** What is beside the pane. */
export interface Shown {
  /** The chosen entry: "teaching", or the kind and id of a demo or lab. */
  current: string;
  contentHtml: string;
}

export const entryId = (choice: Choice): string => (choice.kind === "teaching" ? "teaching" : `${choice.kind}:${choice.id}`);

/** The message an element sends to the extension when it is pressed. */
const message = (sent: object): string => JSON.stringify(sent);

const chevron = () => fill("icon-chevron");

const FLAGS: Record<string, string> = { en: "flag-en", de: "flag-de" };

/** The way back: a chevron and the name of the level above. */
export function titleBar(back: string, title?: string, end: Html = NONE): Html {
  return fill("bar", {
    level: back.toLowerCase(),
    message: message({ type: "back" }),
    icon: fill("icon-back"),
    back,
    heading: title ? fill("bar-title", { title }) : NONE,
    end,
  });
}

const number = (value: string | number) => fill("number", { value });

function logistics(c: ClassView): Html[] {
  const part = (key: string, heading: string, items: Html[]) =>
    items.length ? [fill("part", { key, heading, chevron: chevron(), body: fill("list", { items }) })] : [];
  const htmls = (items: string[]) => items.map((html) => fill("item", { content: raw(html) }));
  const setup = c.setup.map((s) =>
    s.guide ? fill("setup-guide", { message: message({ type: "setup", number: s.number }), title: s.title }) : fill("item", { content: s.title }),
  );
  const facts = c.facts.map((f) => {
    // A tooltip that says no more than the fact itself is left out.
    const more = f.tooltip && f.tooltip !== String(f.value) ? tip(f.label, f.tooltip) : { tip: undefined, sub: undefined };
    return fill("fact", { ...more, value: f.value === null ? NONE : number(f.value), label: f.label });
  });
  return [
    ...part("audience", "Audience", htmls(c.audienceHtml)),
    ...part("prerequisites", "Prerequisites", htmls(c.prerequisitesHtml)),
    ...part("setup", "Setup requirements", setup),
    ...(facts.length ? [fill("facts", { facts })] : []),
  ];
}

const stats = (items: Array<{ count?: number; label: string }>) =>
  fill("stats", { items: items.map((i) => fill("stat", { number: i.count === undefined ? NONE : number(i.count), label: i.label })) });

function moduleCard(m: ModuleSummary): Html {
  const counts = [
    { count: m.demoCount, label: "Demos" },
    { count: m.labCount, label: "Labs" },
    { count: m.slideCount, label: "Slides" },
    { count: m.videoCount ?? 0, label: "Videos" },
    { count: m.instructionCount ?? 0, label: "Instructions" },
    ...((m.checkpointQuestionCount ?? 0) > 0 ? [{ count: m.checkpointQuestionCount, label: "Checkpoints" }] : []),
    ...((m.finalQuestionCount ?? 0) > 0 ? [{ label: "Final exam" }] : []),
  ];
  const open = message({ type: "module", id: m.id });
  return fill("module-card", {
    message: open,
    number: String(m.sequence).padStart(2, "0"),
    title: m.title,
    topics: m.topics?.length ? fill("topics", { items: m.topics.map((t) => fill("item", { content: t.title })) }) : NONE,
    stats: stats(counts),
    start: fill("start", { ...named("Open this module", `Module ${m.sequence}: ${m.title}`), message: open, icon: fill("icon-play") }),
  });
}

function quizCard(quiz: NonNullable<ClassView["quiz"]>): Html {
  return fill("quiz", {
    icon: fill("icon-quiz"),
    stats: stats([{ count: quiz.questionCount, label: "Questions" }]),
    start: quiz.url ? fill("quiz-start", { ...named("Start the quiz"), url: quiz.url }) : NONE,
  });
}

export function classView(c: ClassView, back: string): string {
  const flag = FLAGS[(c.language ?? "").slice(0, 2).toLowerCase()];
  return fill("class", {
    bar: titleBar(back, c.title, flag ? fill(flag) : NONE),
    pictured: c.image ? " pictured" : "",
    tags: c.tags.length ? fill("tags", { items: c.tags.map((t) => fill("item", { content: t })) }) : NONE,
    level: c.level ? fill("level", { level: c.level }) : NONE,
    description: c.descriptionHtml ? fill("prose", { content: raw(c.descriptionHtml) }) : NONE,
    logistics: logistics(c),
    picture: c.image ? fill("picture", { src: c.image }) : NONE,
    modules: c.modules.map(moduleCard),
    quiz: c.quiz ? quizCard(c.quiz) : NONE,
  }).text;
}

export function setupView(s: SetupView): string {
  const downloads = s.downloads.map((d) => fill("item", { content: fill("link", { url: d.url, text: d.label }) }));
  return fill("setup", {
    bar: titleBar("Class", s.title),
    content: raw(s.contentHtml),
    downloads: downloads.length ? fill("list", { items: downloads }) : NONE,
  }).text;
}

function download(kind: "demo" | "lab", entry: DemoSummary, reserve: boolean): Html {
  const downloads = entry.downloads ?? [];
  if (!downloads.length) return reserve ? fill("slot") : NONE;
  const load = (file?: number) => message({ type: "download", kind, id: entry.id, file });
  const of = `${kind === "lab" ? "Lab" : "Demo"} ${entry.sequence}: ${entry.title}`;
  const words = downloadWords(downloads);
  const one = (words: string, file?: number) => fill("tool", { ...named(words, of), message: load(file), icon: fill("icon-download") });
  if (isPair(downloads)) return one("Download starter and solution");
  if (downloads.length === 1) return one(`Download ${words[0]}`, 0);
  // A name in the menu is read where it stands; the page adds a tooltip only to one it has to cut.
  const items = downloadLabels(downloads).map((text, i) => fill("menu-item", { label: `Download ${words[i]}, ${of}`, message: load(i), text }));
  return fill("download-menu", { ...named("Download files", `${of}, ${downloads.length} files`), icon: fill("icon-download"), items });
}

const choose = (choice: Choice) => message({ type: "choose", choice });

/** The class's title, which opens the class page as the Back link does. */
function classTitle(v: ModuleView): Html {
  const title = v.resources.courseTitle;
  if (!title) return NONE;
  return fill("class-title", { title: v.classPage ? fill("class-link", { message: message({ type: "back" }), title }) : title });
}

function teachings(v: ModuleView): Html {
  const items = v.resources.teachings.map((m) => {
    const content = fill("row-content", { number: m.number, title: m.title });
    const here = m.id === v.moduleId;
    const open = m.id
      ? fill("row", {
          id: here ? "teaching" : undefined,
          current: here && v.shown.current === "teaching" ? "true" : undefined,
          message: here ? choose({ kind: "teaching" }) : message({ type: "module", id: m.id }),
          content,
        })
      : fill("row-still", { content });
    return fill("entry", { open, download: NONE });
  });
  return fill("list", { items });
}

/** The demos or labs of the module, the one shown marked, each with its download. */
function entries(v: ModuleView, kind: "demo" | "lab"): Html {
  const list = kind === "demo" ? v.resources.demos : v.resources.labs;
  const reserve = list.some((e) => e.downloads?.length);
  const items = list.map((e) => {
    const id = `${kind}:${e.id}`;
    const open = fill("row", {
      id,
      current: id === v.shown.current ? "true" : undefined,
      message: choose({ kind, id: e.id }),
      content: fill("row-content", { number: e.sequence, title: e.title }),
    });
    return fill("entry", { open, download: download(kind, e, reserve) });
  });
  return fill("list", { items });
}

/** The collapse button of the pane and the expand button of its rail: one control, `aria-expanded` says which way it goes. */
const toggle = (collapsed: boolean) =>
  fill("toggle", {
    label: collapsed ? "Expand navigation" : "Collapse navigation",
    expanded: String(!collapsed),
    icon: fill(collapsed ? "icon-expand" : "icon-collapse"),
  });

/** The way to the list of classes, in the pane's head and in its rail, both of which stay in sight while the page scrolls. */
const home = () => fill("home", { message: message({ type: "home" }), icon: fill("icon-home") });

const sectionIcon = ({ key, path }: Section) => fill("icon-section", { key, path });

function rail(v: ModuleView): Html {
  const buttons = railEntries(v.resources, chosenSection(v.shown.current)).map(({ section, count, active }) => {
    const noun = section.title.toLowerCase();
    return fill("rail-button", {
      ...named(section.title, `${count} ${count === 1 ? noun.slice(0, -1) : noun}`),
      section: section.key,
      current: active ? "true" : undefined,
      icon: sectionIcon(section),
      count: railCount(count),
    });
  });
  return fill("rail", { inert: !v.collapsed, toggle: toggle(true), home: home(), buttons: join(buttons) });
}

function section(v: ModuleView, s: Section): Html {
  const own = s.key === "teachings";
  const current = own ? (v.resources.teachings.find((m) => m.id === v.moduleId) ?? v.resources.teachings[0]) : undefined;
  return fill("section", {
    key: s.key,
    // Teachings starts collapsed, also while a teaching is shown; the page script opens it again once the person has opened it.
    open: !own && s.key === chosenSection(v.shown.current),
    icon: sectionIcon(s),
    heading: current ? fill("teachings-title", { title: s.title, current: current.title }) : fill("section-title", { title: s.title }),
    chevron: chevron(),
    body: own ? teachings(v) : entries(v, s.key === "demos" ? "demo" : "lab"),
  });
}

function pane(v: ModuleView): Html {
  const assets = v.assets
    ? fill("assets", {
        ...named("Files of all demos and labs of this class", "Unpacked into your workspace folder"),
        message: message({ type: "downloadAll" }),
        icon: fill("icon-download"),
        text: ASSETS_LABEL,
      })
    : NONE;
  return fill("pane", {
    collapsed: v.collapsed ? " collapsed" : "",
    inert: v.collapsed,
    home: home(),
    toggle: toggle(false),
    title: classTitle(v),
    sections: shownSections(v.resources).map((s) => section(v, s)),
    assets,
    rail: rail(v),
  });
}

export function moduleView(v: ModuleView, back: string): string {
  return fill("module", {
    bar: titleBar(back, v.title, fill("module-number", { sequence: v.sequence })),
    pane: pane(v),
    content: raw(v.shown.contentHtml),
  }).text;
}

/** A lab or demo guide with the way to its neighbours, as the web viewer has it. */
export function guideView(kind: "demo" | "lab", sequence: number, contentHtml: string, previous?: string, next?: string): string {
  const step = (id: string | undefined, label: string, side = "") => (id ? fill("step", { side, message: choose({ kind, id }), label }) : NONE);
  return fill("guide", {
    kind: kind === "lab" ? "Lab" : "Demo",
    sequence,
    content: raw(contentHtml),
    steps: previous || next ? fill("steps", { previous: step(previous, `Previous ${kind}`), next: step(next, `Next ${kind}`, " next") }) : NONE,
  }).text;
}

export const guideFailed = (kind: "demo" | "lab"): string => fill("guide-failed", { kind }).text;
