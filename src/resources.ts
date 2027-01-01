// The Resources of a module: one definition of the sections for the page and the tree, and the data behind them.
// No vscode import: unit-testable with node:test.
import { ClassBuilderClient, CourseDetail, CourseMetadata, DemoSummary, LabSummary, ModuleDetail, Teach, resolveMediaUrl } from "./classClient";

export type SectionKey = "teachings" | "demos" | "labs";

export interface Section {
  key: SectionKey;
  title: string;
  /** The codicon and theme colour of the side bar tree. */
  codicon: string;
  color: string;
  /** The path of the web app's Material Design icon, 24 x 24. */
  path: string;
}

/** In the order of the web pane. */
export const SECTIONS: readonly Section[] = [
  { key: "teachings", title: "Teachings", codicon: "list-unordered", color: "charts.yellow", path: "M7,5H21V7H7V5M7,13V11H21V13H7M4,4.5A1.5,1.5 0 0,1 5.5,6A1.5,1.5 0 0,1 4,7.5A1.5,1.5 0 0,1 2.5,6A1.5,1.5 0 0,1 4,4.5M4,10.5A1.5,1.5 0 0,1 5.5,12A1.5,1.5 0 0,1 4,13.5A1.5,1.5 0 0,1 2.5,12A1.5,1.5 0 0,1 4,10.5M7,19V17H21V19H7M4,16.5A1.5,1.5 0 0,1 5.5,18A1.5,1.5 0 0,1 4,19.5A1.5,1.5 0 0,1 2.5,18A1.5,1.5 0 0,1 4,16.5Z" },
  { key: "demos", title: "Demos", codicon: "play-circle", color: "charts.red", path: "M2,3H10A2,2 0 0,1 12,1A2,2 0 0,1 14,3H22V5H21V16H15.25L17,22H15L13.25,16H10.75L9,22H7L8.75,16H3V5H2V3M5,5V14H19V5H5M11.85,11.85C11.76,11.94 11.64,12 11.5,12A0.5,0.5 0 0,1 11,11.5V7.5A0.5,0.5 0 0,1 11.5,7C11.64,7 11.76,7.06 11.85,7.15L13.25,8.54C13.57,8.86 13.89,9.18 13.89,9.5C13.89,9.82 13.57,10.14 13.25,10.46L11.85,11.85Z" },
  { key: "labs", title: "Labs", codicon: "beaker", color: "charts.green", path: "M5,19A1,1 0 0,0 6,20H18A1,1 0 0,0 19,19C19,18.79 18.93,18.59 18.82,18.43L13,8.35V4H11V8.35L5.18,18.43C5.07,18.59 5,18.79 5,19M6,22A3,3 0 0,1 3,19C3,18.4 3.18,17.84 3.5,17.37L9,7.81V6A1,1 0 0,1 8,5V4A2,2 0 0,1 10,2H14A2,2 0 0,1 16,4V5A1,1 0 0,1 15,6V7.81L20.5,17.37C20.82,17.84 21,18.4 21,19A3,3 0 0,1 18,22H6M13,16L14.34,14.66L16.27,18H7.73L10.39,13.39L13,16M12.5,12A0.5,0.5 0 0,1 13,12.5A0.5,0.5 0 0,1 12.5,13A0.5,0.5 0 0,1 12,12.5A0.5,0.5 0 0,1 12.5,12Z" },
];

/** The link below the sections. */
export const ASSETS_LABEL = "Download all class assets";

/** What is chosen in the pane, and so shown beside it: the teaching of the module, or one demo or lab. */
export type Choice = { kind: "teaching" } | { kind: "demo" | "lab"; id: string };

export interface TeachingEntry {
  /** Null when the class has a module the app does not list. */
  id: string | null;
  number: number;
  title: string;
}

export interface Resources {
  courseTitle: string | null;
  teachings: TeachingEntry[];
  /** The teaching of the module, all its parts in one Markdown text. */
  teaching: string;
  demos: DemoSummary[];
  labs: LabSummary[];
  /** Where the class's files are, and the file each text is written in, which its images are relative to. */
  media: { root: string; teaching?: string; demos: Record<string, string>; labs: Record<string, string> };
}

/** The paragraphs of a transcript under each of its H2 headings, one list per video. */
function paragraphsByVideo(markdown: string): string[][] {
  const videos: string[][] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) videos[videos.length - 1]?.push(paragraph.join(" "));
    paragraph = [];
  };
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^(#{1,6})\s+/.exec(line);
    if (heading) {
      flush();
      if (heading[1].length === 2) videos.push([]);
    } else if (line === "") flush();
    else paragraph.push(line);
  }
  flush();
  return videos;
}

interface LoadedTeach {
  teach: Teach;
  /** What every path in the .teach is relative to; empty when they are addresses already. */
  base: string;
}

/** The class's .teach file, or nothing: without one the teaching is what the module itself carries. */
async function loadTeach(client: ClassBuilderClient, module: ModuleDetail, pointer: string | undefined, root: string): Promise<LoadedTeach | null> {
  if (module.moduleOnly) return module.teach?.modules ? { teach: module.teach, base: "" } : null;
  if (!pointer || pointer.includes(":")) return null;
  try {
    const teach = JSON.parse((await client.downloadMedia(root + pointer)).buffer.toString("utf8")) as Teach;
    const folder = pointer.includes("/") ? pointer.slice(0, pointer.lastIndexOf("/") + 1) : "";
    return teach?.modules ? { teach, base: root + folder } : null;
  } catch {
    return null;
  }
}

/** The folder a class's files are served from. */
export const classMediaRoot = (serverUrl: string, mediaRoot: string | null | undefined, slug: string): string =>
  resolveMediaUrl(serverUrl, `/media/${mediaRoot ?? `classes/${slug}/`}`);

/**
 * Everything the pane of one module lists. `course` is left out for a module the person has without its class; one that is
 * still on its way is waited for beside the class's manifest.
 */
export async function loadResources(client: ClassBuilderClient, module: ModuleDetail, awaited?: CourseDetail | Promise<CourseDetail | undefined>): Promise<Resources> {
  // A class without a readable manifest still has its module's own text and its entries.
  const [course, metadata] = await Promise.all([awaited, client.getCourseMetadata(module.courseId).catch((): CourseMetadata => ({}))]);
  const root = classMediaRoot(client.serverUrl, module.mediaRoot ?? course?.mediaRoot, module.courseSlug);
  const loaded = await loadTeach(client, module, metadata.teach, root);
  const address = (file: string) => (loaded?.base ? loaded.base + file : resolveMediaUrl(client.serverUrl, file));
  /** An address with the key of one file becomes the one under the class, whose key opens the files beside it too. */
  const inClass = (url: string) => url.replace(/^.*\/media\/k\/[^/]+\/classes\/[^/]+\//, () => root);
  const taught = loaded?.teach.modules.find((m) => m.id === module.slug) ?? loaded?.teach.modules.find((m) => m.number === module.sequence);
  const transcript = loaded && taught ? await client.downloadMedia(address(taught.transcript)).then((f) => f.buffer.toString("utf8"), () => "") : "";

  let parts = (module.slides ?? []).map((s) => s.narrationText ?? "");
  if (taught && transcript) {
    const paragraphs = paragraphsByVideo(transcript);
    parts = taught.videos.flatMap((video, v) =>
      video.paragraphs.length ? video.slides.map((s) => (s.paragraph < video.paragraphs.length ? (paragraphs[v]?.[s.paragraph] ?? "") : "")) : [],
    );
  }
  // Slides that stay on one paragraph say it once in the one text.
  const said = parts.filter((text, i) => text.trim() && text !== parts[i - 1]);

  const own = metadata.modules?.find((m) => m.id === module.slug) ?? metadata.modules?.find((m) => m.number === module.sequence);
  const written = (pointer: string | undefined) => (pointer ? new URL(/^https?:/i.test(pointer) ? pointer : root + pointer.replace(/^\//, "")).href : undefined);
  const guides = (kind: "demos" | "labs", entries: DemoSummary[]) =>
    Object.fromEntries(
      entries.flatMap((entry) => {
        const named = taught?.videos.flatMap((v) => v.demos ?? []).find((d) => kind === "demos" && d.title === entry.title)?.guide;
        const file = written(own?.[kind]?.[entry.sequence - 1]?.guide) ?? (named ? new URL(inClass(address(named))).href : undefined);
        return file ? [[entry.id, file]] : [];
      }),
    );

  const listed = course?.modules ?? [module];
  const teachings: TeachingEntry[] =
    loaded && taught && transcript
      ? loaded.teach.modules.map((tm) => ({
          id: listed.find((m) => m.slug === tm.id)?.id ?? (tm === taught ? module.id : null),
          number: tm.number,
          title: tm.title,
        }))
      : listed.map((m) => ({ id: m.id, number: m.sequence, title: m.title }));

  const demos = module.demos ?? [];
  const labs = module.labs ?? [];
  return {
    courseTitle: (transcript ? loaded?.teach.course?.title : undefined) ?? course?.title ?? module.courseTitle ?? null,
    teachings,
    teaching: said.length ? said.join("\n\n") : (module.knowledgeMarkdown ?? ""),
    demos,
    labs,
    media: {
      root,
      teaching: said.length ? (taught && transcript ? inClass(address(taught.transcript)) : undefined) : written(own?.knowledge),
      demos: guides("demos", demos),
      labs: guides("labs", labs),
    },
  };
}

/** The sections a module has entries for. */
export function shownSections(r: Resources): Section[] {
  return SECTIONS.filter((s) => r[s.key].length > 0);
}

/** What the page keeps: true when the pane is collapsed to its rail. Expanded is the default. */
export const collapsedFromSaved = (saved: unknown): boolean => saved === true;

/** The section the chosen entry belongs to. */
export function chosenSection(current: string): SectionKey | undefined {
  if (current === "teaching") return "teachings";
  if (current.startsWith("demo:")) return "demos";
  return current.startsWith("lab:") ? "labs" : undefined;
}

export interface RailEntry {
  section: Section;
  count: number;
  active: boolean;
}

/** One button of the collapsed pane per section it shows. */
export function railEntries(r: Resources, active?: SectionKey): RailEntry[] {
  return shownSections(r).map((section) => ({ section, count: r[section.key].length, active: section.key === active }));
}

/** Three digits do not fit the rail. */
export const railCount = (n: number): string => (n > 99 ? "99+" : String(n));

const KIND_LABEL: Record<string, string> = { starter: "Starter", solution: "Solution" };

/** The words of a download menu: the kind where it names one file, else the file's name. */
export function downloadLabels(downloads: ReadonlyArray<{ kind: string; name: string }>): string[] {
  return downloads.map((d) => (downloads.filter((o) => o.kind === d.kind).length > 1 ? d.name : (KIND_LABEL[d.kind] ?? d.name)));
}

/** Starter and solution are taken together, with every other file of the entry, and nobody is asked which. */
export const isPair = (downloads: ReadonlyArray<{ kind: string }>): boolean => ["starter", "solution"].every((kind) => downloads.some((d) => d.kind === kind));

/** The same labels inside a sentence: a kind in lower case, a file name as it is. */
export function downloadWords(downloads: ReadonlyArray<{ kind: string; name: string }>): string[] {
  return downloadLabels(downloads).map((label, i) => (label === KIND_LABEL[downloads[i].kind] ? label.toLowerCase() : label));
}
