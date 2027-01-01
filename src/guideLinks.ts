// The links of the downloaded guides, turned from the layout of the class's repository into the one of the download.
// No vscode import: unit-testable with node:test.
import * as fs from "node:fs";
import * as path from "node:path";
import { ClassBuilderClient, CourseDetail, CourseMetadata, DownloadLink, ModuleDetail, ModuleSummary } from "./classClient";
import { appPage } from "./invitationLink";
import { readLinks, rewriteLinks } from "./markdownLinks";
import { downloadName, itemPath, moduleSegment, repoOf, setupSegment } from "./classLayout";

/** A guide written by this download, as its path below the folder of the class, with what it brought along. */
export interface WrittenGuide {
  file: string;
  /** The path in the repository of a downloaded text file; a guide's own is found by its place. */
  repoPath?: string;
  /** The folder in the repository an unpacked text file came in: a link into it stays as it is written. */
  within?: string;
  downloads?: DownloadLink[];
}

export interface LinkJob {
  client: ClassBuilderClient;
  courseId: string;
  courseSlug: string;
  /** The folder of the class where the download was written. */
  classDir: string;
  /** The same folder where the download is going, when that is another one. */
  onDisk?: string;
  written: WrittenGuide[];
  /** The modules already loaded. */
  modules?: ModuleDetail[];
}

interface Guide {
  repoPath: string;
  local: string;
  page: string;
}

interface Holder {
  dir: string;
  downloads: DownloadLink[];
}

/** What a class and a module loaded alone both say about a module. */
type Mod = Pick<ModuleSummary, "id" | "slug" | "sequence" | "labs" | "demos">;

const IMAGE = /\.(png|jpe?g|gif|svg|webp|bmp|ico|avif)$/i;
const posix = path.posix;

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** The folder in the repository beside which every download of a guide lies; undefined when they do not share one. */
function sharedFolder(downloads: DownloadLink[]): string | undefined {
  const parents = new Set(downloads.map((d) => repoOf(d)).map((r) => r && posix.dirname(r.path)));
  const [only] = parents;
  return parents.size === 1 ? only : undefined;
}

/** The slug the server gives a lab or demo from the path of its guide. */
function slugOf(guide: string): string {
  const parts = guide.split("/");
  const name = parts[parts.length - 1].replace(/\.[^.]*$/, "");
  const raw = name.toLowerCase() === "readme" && parts.length > 1 ? parts[parts.length - 2] : name;
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 160);
}

const cleanRepoPath = (value: string) => posix.normalize(value.replace(/\\/g, "/").replace(/^\.\//, ""));

/** Every guide of the class whose path in the repository is known, by the place it has in a download. */
function guidesOf(job: LinkJob, course: CourseDetail | undefined, modules: Mod[], metadata: CourseMetadata | undefined): Guide[] {
  const guides: Guide[] = [];
  const add = (repoPath: string | null | undefined, local: string, page: string) => {
    if (repoPath && !/^[a-z]+:/i.test(repoPath)) guides.push({ repoPath: cleanRepoPath(repoPath), local, page });
  };
  const classPage = `/classes/${job.courseId}`;
  for (const mod of modules) {
    const entry = metadata?.modules?.find((m, i) => (m.number ?? i + 1) === mod.sequence);
    if (!entry) continue;
    const segment = moduleSegment(mod);
    add(entry.knowledge, `${segment}/knowledge.md`, `${classPage}/module/${mod.id}`);
    for (const kind of ["demo", "lab"] as const) {
      const listed = (kind === "demo" ? entry.demos : entry.labs) ?? [];
      const items = (kind === "demo" ? mod.demos : mod.labs) ?? [];
      for (const item of items) {
        // By the slug, which the server makes from the path; by the place in the list only where no path gives that slug.
        const named = listed.filter((l) => l.guide && slugOf(l.guide) === item.slug);
        const found = named.length === 1 ? named[0] : listed[item.sequence - 1];
        add(found?.guide, `${segment}/${itemPath(kind, item, items)}/README.md`, `/${kind}s/${item.id}`);
      }
    }
  }
  (course?.setupRequirements ?? []).forEach((r) => add(r.guidePath, `setup/${setupSegment(r)}/README.md`, `${classPage}/setup/${r.number}`));
  add(metadata?.deployment?.guide, "deployment.md", classPage);
  return guides;
}

const holdersOf = (mod: Mod): Holder[] =>
  (["demo", "lab"] as const).flatMap((kind) =>
    ((kind === "demo" ? mod.demos : mod.labs) ?? []).map((item, _, siblings) => ({
      dir: `${moduleSegment(mod)}/${itemPath(kind, item, siblings)}`,
      downloads: item.downloads ?? [],
    })),
  );

/** Where a path of the repository lies now, when a download brought it; `exists` takes a path below the class folder. */
function broughtBy(holders: Holder[], target: string, exists: (local: string) => boolean): string | undefined {
  for (const { dir, downloads } of holders) {
    for (const download of downloads) {
      const repo = repoOf(download);
      if (!repo || (target !== repo.path && !target.startsWith(`${repo.path}/`))) continue;
      const rest = target.slice(repo.path.length + 1);
      const base = repo.folder ? posix.basename(repo.path) : downloadName(download.name, repo.path);
      // An archive keeps its folder, unless that has the name of the one it goes into; starter and solution may have their own.
      const places = [`${dir}/${base}`];
      if (repo.folder) {
        places.push(`${dir}/${download.kind}/${base}`);
        if (base.toLowerCase() === download.kind) places.push(`${dir}/${download.kind}`);
        if (base.toLowerCase() === posix.basename(dir).toLowerCase()) places.push(dir);
      }
      const found = places.map((place) => (rest ? `${place}/${rest}` : place)).find(exists);
      if (found) return found;
    }
  }
  return undefined;
}

/** Rewrites the relative links of every guide this download wrote. Returns the images stored beside them. */
export async function linkGuides(job: LinkJob): Promise<string[]> {
  const stored = new Set<string>();
  const { client, courseId, classDir, onDisk } = job;
  const course = await client.getCourse(courseId).catch(() => undefined);
  const metadata = await client.getCourseMetadata(courseId).catch(() => undefined);
  const loaded = new Map((job.modules ?? []).map((m) => [m.id, m]));
  const known: Mod[] = course?.modules ?? job.modules ?? [];
  const modules = known.map((m): Mod => loaded.get(m.id) ?? m);
  const guides = guidesOf(job, course, modules, metadata);
  const byRepo = new Map(guides.map((g) => [g.repoPath.toLowerCase(), g]));
  const byLocal = new Map(guides.map((g) => [g.local, g]));
  const mediaRoot = course?.mediaRoot ?? job.modules?.find((m) => m.mediaRoot)?.mediaRoot ?? `classes/${job.courseSlug}/`;

  const exists = (local: string) => fs.existsSync(path.join(classDir, local)) || (!!onDisk && fs.existsSync(path.join(onDisk, local)));

  const holders: Holder[] = [...job.written.map((w) => ({ dir: posix.dirname(w.file), downloads: w.downloads ?? [] })), ...[...loaded.values()].flatMap(holdersOf)];
  const asked = new Set(loaded.keys());
  /** The downloads of the other modules are only loaded when a link names their folder. */
  const loadFor = async (target: string) => {
    const parts = new Set(target.split("/"));
    for (const summary of modules) {
      if (asked.has(summary.id) || !parts.has(summary.slug)) continue;
      asked.add(summary.id);
      const mod = await client.getModule(summary.id).catch(() => undefined);
      if (mod) holders.push(...holdersOf(mod));
    }
  };

  const images = new Map<string, Promise<Buffer | undefined>>();
  const fetchImage = (repoPath: string) => {
    let found = images.get(repoPath);
    if (!found) {
      const address = `${mediaRoot}${repoPath.split("/").map(encodeURIComponent).join("/")}`;
      found = client.downloadMedia(address).then(
        (file) => file.buffer,
        () => undefined,
      );
      images.set(repoPath, found);
    }
    return found;
  };

  /** The place of an image beside the guide, fetched and stored there; undefined when the class does not give it. */
  const storeImage = async (repoPath: string, repoDir: string, guideDir: string): Promise<string | undefined> => {
    let beside = posix.relative(repoDir, repoPath);
    if (beside.startsWith("..")) beside = `images/${posix.basename(repoPath)}`;
    const data = await fetchImage(repoPath);
    const plain = posix.join(guideDir, beside);
    if (!data) return onDisk && fs.existsSync(path.join(onDisk, plain)) ? plain : undefined;
    const extension = posix.extname(plain);
    for (let n = 1; ; n++) {
      const local = n === 1 ? plain : `${plain.slice(0, plain.length - extension.length)}-${n}${extension}`;
      const file = path.join(classDir, local);
      if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, data);
        stored.add(local);
        return local;
      }
      if (fs.readFileSync(file).equals(data)) return local;
    }
  };

  for (const written of job.written) {
    const file = path.join(classDir, written.file);
    if (!fs.existsSync(file)) continue;
    // Without the guide's own path, the folder its downloads come from says where its links start.
    const folder = sharedFolder(written.downloads ?? []);
    const repoPath = written.repoPath ?? byLocal.get(written.file)?.repoPath ?? (folder === undefined ? undefined : posix.join(folder, "README.md"));
    const guideDir = posix.dirname(written.file);
    const bytes = fs.readFileSync(file);
    const text = bytes.toString("utf8");
    // A file in another encoding would not come out as it went in.
    if (!Buffer.from(text, "utf8").equals(bytes)) continue;
    // Where not even that is known, only a link that finds its file beside the guide as it is written stays.
    if (!repoPath) {
      const kept = rewriteLinks(text, (target) => (exists(posix.join(guideDir, decode(target.split(/[?#]/)[0]))) ? target : null));
      if (kept !== text) fs.writeFileSync(file, kept, "utf8");
      continue;
    }
    const repoDir = posix.dirname(repoPath);
    const addresses = new Map<string, string | null>();

    const resolve = async (target: string, image: boolean): Promise<string | null> => {
      const hash = target.indexOf("#");
      const anchor = hash < 0 ? "" : target.slice(hash);
      const plain = decode((hash < 0 ? target : target.slice(0, hash)).split("?")[0]);
      const joined = plain.startsWith("/") ? plain.slice(1) : posix.join(repoDir, plain);
      const repo = posix.normalize(joined || ".").replace(/\/$/, "");
      const { within } = written;
      if (within && (repo === within || repo.startsWith(`${within}/`))) return target;
      if (repo === ".." || repo.startsWith("../")) return null;
      const slash = plain.endsWith("/") ? "/" : "";
      const to = (local: string) => posix.relative(guideDir, local) || posix.basename(written.file);

      // In a project's own file a path from "/" may mean the project's site: it changes only when it names a part of the class.
      const own = within && plain.startsWith("/") ? target : null;

      const guide = image ? undefined : (byRepo.get(repo.toLowerCase()) ?? byRepo.get(posix.join(repo, "readme.md").toLowerCase()));
      if (guide) {
        if (exists(guide.local)) return `${to(guide.local)}${anchor}`;
        return appPage(client.serverUrl, guide.page) ?? null;
      }
      await loadFor(repo);
      const brought = broughtBy(holders, repo, exists);
      if (brought) return `${to(brought)}${slash}${anchor}`;
      if (own !== null || !IMAGE.test(repo)) return own;
      const beside = await storeImage(repo, repoDir, guideDir);
      return beside ? `${to(beside)}${anchor}` : null;
    };

    for (const { target, image } of readLinks(text).targets) {
      const key = `${image} ${target}`;
      if (!addresses.has(key)) addresses.set(key, await resolve(target, image));
    }
    const linked = rewriteLinks(text, (target, image) => addresses.get(`${image} ${target}`) ?? null);
    if (linked !== text) fs.writeFileSync(file, linked, "utf8");
  }
  return [...stored];
}

/**
 * Whether a guide on disk differs from the downloaded one only because fewer of its links could be resolved then: a page of the app
 * or plain words where the file now stands. Such a file is not the learner's work and is replaced without asking.
 */
export function isEarlierForm(onDisk: string, downloaded: string, serverUrl: string): boolean {
  const app = appPage(serverUrl, "/");
  // A page of the app read as a relative link, so that it is one of the links that may differ.
  const own = (text: string) => (app ? text.split(app).join("app-page/") : text);
  const before = readLinks(own(onDisk));
  const after = readLinks(own(downloaded));
  const now = new Set(after.targets.map((t) => t.target));
  return before.words === after.words && before.targets.every((t) => t.target.startsWith("app-page/") || now.has(t.target));
}
