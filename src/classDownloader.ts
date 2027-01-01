// Pure Node.js downloader for classes, modules, demos, labs, and demo/lab assets.
import * as fs from "node:fs";
import * as path from "node:path";
import { ClassBuilderClient, DemoSummary, DownloadLink, LabSummary, ModuleDetail } from "./classClient";
import { Kind, downloadName, itemPath, moduleName, moduleSegment, repoOf, sanitizeSegment, setupSegment } from "./classLayout";
import { WrittenGuide, linkGuides } from "./guideLinks";
import { extractZip, isExtractableZipName, isZipBuffer, plannedFiles, topNames } from "./zipExtract";

export interface DownloadResult {
  rootDir: string;
  files: string[];
  /** Number of the learner's own files that were left as they are. */
  kept?: number;
  guideFile?: string;
  mode?: "export" | "learner";
}

export type ProgressCallback = (message: string) => void;

const DOWNLOADS_PREFIX = "class-builder/downloads/";
const ASSETS_PREFIX = "class-builder/assets/";

export { itemPath, moduleName, moduleSegment, sanitizeSegment };

/** The demos and then the labs of a module. */
const itemsOf = (module: ModuleDetail): Array<{ kind: Kind; item: DemoSummary | LabSummary }> => [
  ...(module.demos ?? []).map((item) => ({ kind: "demo" as const, item })),
  ...(module.labs ?? []).map((item) => ({ kind: "lab" as const, item })),
];

function writeTextFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function toRelPosix(rootDir: string, filePath: string): string {
  return path.relative(rootDir, filePath).replace(/\\/g, "/");
}

function shouldExtractArchive(filename: string, buffer: Buffer): boolean {
  return isExtractableZipName(filename) && isZipBuffer(buffer);
}

/** Downloads one lab/demo/setup asset and extracts it if it is a ZIP archive, or writes the file directly. */
export async function downloadAsset(
  client: ClassBuilderClient,
  download: DownloadLink,
  destDir: string,
  onProgress?: ProgressCallback,
): Promise<DownloadResult> {
  return writeAsset(await fetchAsset(client, download, onProgress), destDir);
}

async function fetchAsset(client: ClassBuilderClient, download: DownloadLink, onProgress?: ProgressCallback) {
  onProgress?.(`Downloading ${download.name}...`);
  const fetched = await client.downloadMedia(download.url);
  const effectiveName = fetched.filename || download.name || "asset";
  const archive = shouldExtractArchive(effectiveName, fetched.buffer) || shouldExtractArchive(download.name, fetched.buffer);
  return { download, buffer: fetched.buffer, effectiveName, archive };
}

function writeAsset({ download, buffer, effectiveName, archive }: Awaited<ReturnType<typeof fetchAsset>>, destDir: string): DownloadResult {
  fs.mkdirSync(destDir, { recursive: true });
  if (archive) return { rootDir: destDir, files: extractZip(buffer, destDir) };

  const safeName = downloadName(download.name || effectiveName, repoOf(download)?.path ?? "");
  fs.writeFileSync(path.join(destDir, safeName), buffer);
  return { rootDir: destDir, files: [safeName] };
}

/** The text files of an unpacked folder, each with where it lies in the repository. `files` are relative to where it went. */
function textsInside(download: DownloadLink, files: string[]): WrittenGuide[] {
  const repo = repoOf(download);
  if (!repo?.folder) return [];
  const top = `${path.posix.basename(repo.path)}/`;
  // The folder of an archive is left out where it has the name of the folder it went into.
  const nested = files.every((f) => f.startsWith(top));
  return files
    .filter((f) => /\.md$/i.test(f))
    .map((file) => ({ file, repoPath: `${repo.path}/${nested ? file.slice(top.length) : file}`, within: repo.path }));
}

/** Texts of a folder below the class, as their paths below the folder of the class. */
const below = (dir: string, texts: WrittenGuide[]): WrittenGuide[] => texts.map((t) => ({ ...t, file: `${dir}/${t.file}` }));

/**
 * All downloads of one lab or demo into its folder, the same by every way it is downloaded. A starter and a solution whose files
 * would land on each other, or whose folders have the same name, get a folder each. Returns the files, relative to itemDir, and
 * puts the unpacked text files into `texts`.
 */
export async function downloadItemAssets(
  client: ClassBuilderClient,
  downloads: DownloadLink[],
  itemDir: string,
  onProgress?: ProgressCallback,
  texts: WrittenGuide[] = [],
): Promise<string[]> {
  const assets: Array<Awaited<ReturnType<typeof fetchAsset>>> = [];
  for (const download of downloads) assets.push(await fetchAsset(client, download, onProgress));

  const pair = ["starter", "solution"].map((kind) => assets.filter((a) => a.archive && a.download.kind === kind));
  const meet = (names: (asset: (typeof assets)[number]) => string[]) => {
    const [starter, solution] = pair.map((half) => new Set(half.flatMap(names)));
    return [...starter].some((name) => solution.has(name));
  };
  const apart = meet((a) => plannedFiles(a.buffer, itemDir)) || meet((a) => topNames(a.buffer));

  return assets.flatMap((asset) => {
    const own = apart && pair.flat().includes(asset) ? asset.download.kind : "";
    const written = writeAsset(asset, path.join(itemDir, own)).files;
    const found = textsInside(asset.download, written);
    texts.push(...(own ? below(own, found) : found));
    return written.map((f) => (own ? `${own}/${f}` : f));
  });
}

/** The text files among the downloads of a folder, whose links are written for the repository like those of a guide. */
const textsOf = (dir: string, downloads: DownloadLink[] = []): WrittenGuide[] =>
  downloads.flatMap((download) => {
    const repo = repoOf(download);
    return repo && !repo.folder && /\.md$/i.test(repo.path) ? [{ file: `${dir}/${downloadName(download.name, repo.path)}`, repoPath: repo.path }] : [];
  });

/** The folder of a lab or demo below the one of its class. */
const itemDirOf = (mod: ModuleDetail, kind: Kind, item: DemoSummary | LabSummary): string =>
  `${moduleSegment(mod)}/${itemPath(kind, item, kind === "lab" ? mod.labs : mod.demos)}`;

/** The guide of a module's knowledge and of each of its demos and labs, as writeModuleContent places them. */
const guidesOfModule = (mod: ModuleDetail): WrittenGuide[] => [
  { file: `${moduleSegment(mod)}/knowledge.md` },
  ...itemsOf(mod).flatMap(({ kind, item }) => {
    const dir = itemDirOf(mod, kind, item);
    return [{ file: `${dir}/README.md`, downloads: item.downloads }, ...textsOf(dir, item.downloads)];
  }),
];

/** Downloads a single lab or demo markdown guide and (by default) extracts all of its starter/solution/file assets beside it. */
export async function downloadDemoOrLab(
  client: ClassBuilderClient,
  kind: Kind,
  courseSlug: string,
  moduleSlug: string,
  item: LabSummary | DemoSummary,
  destDir: string,
  options: { includeAssets?: boolean; onProgress?: ProgressCallback; onDisk?: string } = {},
): Promise<DownloadResult> {
  let mod: ModuleDetail | undefined;
  const siblings = async (moduleId: string) => {
    mod = await client.getModule(moduleId).catch(() => undefined);
    return (kind === "lab" ? mod?.labs : mod?.demos) ?? [];
  };
  const texts: WrittenGuide[] = [];
  const result = await writeDemoOrLab(client, kind, courseSlug, moduleSlug, item, destDir, siblings, texts, options);
  const slug = sanitizeSegment(courseSlug, "class");
  const classDir = path.join(destDir, slug);
  const dir = toRelPosix(classDir, result.rootDir);
  const downloads = options.includeAssets === false ? [] : item.downloads;
  const images = await linkGuides({
    client,
    courseId: mod?.courseId ?? "",
    courseSlug: slug,
    classDir,
    onDisk: options.onDisk && path.join(options.onDisk, slug),
    written: [{ file: `${dir}/README.md`, downloads }, ...textsOf(dir, downloads), ...texts],
    modules: mod && [mod],
  });
  result.files.push(...images.map((f) => toRelPosix(result.rootDir, path.join(classDir, f))));
  return result;
}

async function writeDemoOrLab(
  client: ClassBuilderClient,
  kind: Kind,
  courseSlug: string,
  moduleSlug: string,
  item: LabSummary | DemoSummary,
  destDir: string,
  siblings: (moduleId: string) => Promise<Array<DemoSummary | LabSummary>>,
  texts: WrittenGuide[],
  options: { includeAssets?: boolean; onProgress?: ProgressCallback } = {},
): Promise<DownloadResult> {
  const { includeAssets = true, onProgress } = options;
  onProgress?.(`Downloading ${kind} "${item.title}"...`);
  const detail = kind === "lab" ? await client.getLab(item.id) : await client.getDemo(item.id);
  const itemDir = path.join(
    destDir,
    sanitizeSegment(courseSlug, "class"),
    sanitizeSegment(moduleSlug, "module"),
    itemPath(kind, item, await siblings(detail.moduleId)),
  );
  fs.mkdirSync(itemDir, { recursive: true });

  const files: string[] = [];
  const guideFile = path.join(itemDir, "README.md");
  const content = detail.markdownContent?.trim() ? detail.markdownContent : `# ${detail.title}\n`;
  writeTextFile(guideFile, content);
  files.push("README.md");

  if (includeAssets) {
    const found: WrittenGuide[] = [];
    files.push(...(await downloadItemAssets(client, item.downloads ?? [], itemDir, onProgress, found)));
    texts.push(...below(toRelPosix(path.join(destDir, sanitizeSegment(courseSlug, "class")), itemDir), found));
  }

  return { rootDir: itemDir, guideFile, files };
}

/** Downloads one module: its knowledge markdown, every demo guide + assets, and every lab guide + assets. */
export async function downloadModule(
  client: ClassBuilderClient,
  courseSlug: string,
  moduleId: string,
  destDir: string,
  onProgress?: ProgressCallback,
  onDisk?: string,
): Promise<DownloadResult> {
  onProgress?.("Loading module details...");
  const mod = await client.getModule(moduleId);
  const texts: WrittenGuide[] = [];
  const result = await writeModuleContent(client, courseSlug || mod.courseSlug, mod, destDir, texts, onProgress);
  const slug = sanitizeSegment(courseSlug || mod.courseSlug, "class");
  const classDir = path.join(destDir, slug);
  onProgress?.("Linking guides...");
  const images = await linkGuides({
    client,
    courseId: mod.courseId,
    courseSlug: slug,
    classDir,
    onDisk: onDisk && path.join(onDisk, slug),
    written: [...guidesOfModule(mod), ...texts],
    modules: [mod],
  });
  result.files.push(...images.map((f) => toRelPosix(result.rootDir, path.join(classDir, f))));
  return result;
}

async function writeModuleContent(
  client: ClassBuilderClient,
  courseSlug: string,
  mod: ModuleDetail,
  destDir: string,
  texts: WrittenGuide[],
  onProgress?: ProgressCallback,
): Promise<DownloadResult> {
  const modSlug = moduleSegment(mod);
  const modDir = path.join(destDir, sanitizeSegment(courseSlug, "class"), modSlug);
  fs.mkdirSync(modDir, { recursive: true });
  const files: string[] = [];

  if (mod.knowledgeMarkdown?.trim()) {
    const knowledgeFile = path.join(modDir, "knowledge.md");
    writeTextFile(knowledgeFile, mod.knowledgeMarkdown);
    files.push(toRelPosix(modDir, knowledgeFile));
  }

  for (const { kind, item } of itemsOf(mod)) {
    const siblings = async () => (kind === "lab" ? mod.labs : mod.demos);
    const res = await writeDemoOrLab(client, kind, courseSlug, modSlug, item, destDir, siblings, texts, { onProgress });
    files.push(...res.files.map((f) => toRelPosix(modDir, path.join(res.rootDir, f))));
  }

  return { rootDir: modDir, files };
}

/** Downloads and extracts all demo and lab assets for a class into <destDir>/<courseSlug>/. */
export async function downloadClassAssets(
  client: ClassBuilderClient,
  courseId: string,
  courseSlug: string,
  destDir: string,
  onProgress?: ProgressCallback,
  onDisk?: string,
): Promise<DownloadResult> {
  onProgress?.("Loading class modules...");
  const course = await client.getCourse(courseId);
  const slug = sanitizeSegment(course.slug || courseSlug, "class");
  const targetDir = path.join(destDir, slug);
  fs.mkdirSync(targetDir, { recursive: true });

  // Item by item and not from <slug>-assets.zip, which keeps the repository's paths: a lab lands where it does when taken alone.
  const files: string[] = [];
  const written: WrittenGuide[] = [];
  const modules = await Promise.all(course.modules.map((m) => client.getModule(m.id)));
  for (const mod of modules) {
    for (const { kind, item } of itemsOf(mod)) {
      const dir = itemDirOf(mod, kind, item);
      const itemDir = path.join(targetDir, dir);
      const found: WrittenGuide[] = [];
      const taken = await downloadItemAssets(client, item.downloads ?? [], itemDir, onProgress, found);
      files.push(...taken.map((f) => toRelPosix(targetDir, path.join(itemDir, f))));
      written.push(...textsOf(dir, item.downloads), ...below(dir, found));
    }
  }
  const linked = { client, courseId, courseSlug: slug, classDir: targetDir, onDisk: onDisk && path.join(onDisk, slug) };
  files.push(...(await linkGuides({ ...linked, written, modules })));

  return { rootDir: targetDir, files };
}

/** Downloads of a lab or demo taken without its guide, into the folder it has in the class. */
export async function downloadEntryAssets(
  client: ClassBuilderClient,
  downloads: DownloadLink[],
  course: { id: string; slug: string },
  moduleId: string,
  dir: string,
  destDir: string,
  onProgress?: ProgressCallback,
  onDisk?: string,
): Promise<DownloadResult> {
  const slug = sanitizeSegment(course.slug, "class");
  const classDir = path.join(destDir, slug);
  const rootDir = path.join(classDir, dir);
  const found: WrittenGuide[] = [];
  const result: DownloadResult = { rootDir, files: await downloadItemAssets(client, downloads, rootDir, onProgress, found) };
  const written = [...textsOf(dir, downloads), ...below(dir, found)];
  if (written.length) {
    const mod = await client.getModule(moduleId).catch(() => undefined);
    const linked = { client, courseId: course.id, courseSlug: slug, classDir, onDisk: onDisk && path.join(onDisk, slug) };
    const images = await linkGuides({ ...linked, written, modules: mod && [mod] });
    result.files.push(...images.map((f) => toRelPosix(result.rootDir, path.join(classDir, f))));
  }
  return result;
}

/**
 * Unpacks nested demo/lab asset zips inside an extracted class export so starter/solution folders
 * sit directly at their repository paths beside the markdown guides.
 */
function unpackNestedExportAssets(targetDir: string, extractedFiles: string[]): string[] {
  const added: string[] = [];
  const assetsZips = extractedFiles.filter((f) => f.startsWith(ASSETS_PREFIX) && isExtractableZipName(f));

  if (assetsZips.length > 0) {
    for (const rel of assetsZips) {
      const zipPath = path.join(targetDir, ...rel.split("/"));
      if (!fs.existsSync(zipPath)) continue;
      const buf = fs.readFileSync(zipPath);
      if (isZipBuffer(buf)) {
        added.push(...extractZip(buf, targetDir));
      }
    }
    return added;
  }

  // No combined assets zip: unpack individual class-builder/downloads/<repo-path>.zip archives into their parent folder.
  const downloadEntries = extractedFiles.filter((f) => f.startsWith(DOWNLOADS_PREFIX));
  for (const rel of downloadEntries) {
    const filePath = path.join(targetDir, ...rel.split("/"));
    if (!fs.existsSync(filePath)) continue;
    const repoRel = rel.slice(DOWNLOADS_PREFIX.length);
    if (!repoRel) continue;
    if (isExtractableZipName(repoRel)) {
      const buf = fs.readFileSync(filePath);
      if (!isZipBuffer(buf)) continue;
      const parentRel = repoRel.slice(0, -4);
      const slash = parentRel.lastIndexOf("/");
      const parentDir = slash > 0 ? path.join(targetDir, ...parentRel.slice(0, slash).split("/")) : targetDir;
      // The archive holds the folder that belongs into this one, whatever its parent is called.
      const extracted = extractZip(buf, parentDir, { stripPrefix: "" });
      added.push(...extracted.map((f) => toRelPosix(targetDir, path.join(parentDir, ...f.split("/")))));
    } else {
      const destFile = path.join(targetDir, ...repoRel.split("/"));
      if (!fs.existsSync(destFile)) {
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        fs.copyFileSync(filePath, destFile);
        added.push(repoRel);
      }
    }
  }
  return added;
}

/**
 * Downloads and extracts a full class into <destDir>/<courseSlug>/.
 * Uses GET /api/courses/{id}/export when permitted (extracting nested demo/lab assets into place),
 * and falls back to learner-accessible course/module/lab/demo/assets endpoints on 403.
 */
export async function downloadClass(
  client: ClassBuilderClient,
  courseId: string,
  courseSlug: string,
  destDir: string,
  onProgress?: ProgressCallback,
  onDisk?: string,
): Promise<DownloadResult> {
  const slug = sanitizeSegment(courseSlug, "class");
  const targetDir = path.join(destDir, slug);

  onProgress?.(`Downloading class "${courseSlug}"...`);
  const exported = await client.downloadCourseExport(courseId);
  if (exported) {
    onProgress?.("Extracting class archive...");
    const extracted = extractZip(exported.buffer, targetDir);
    onProgress?.("Extracting demo and lab assets...");
    const nested = unpackNestedExportAssets(targetDir, extracted);
    const all = Array.from(new Set([...extracted, ...nested]));
    return { rootDir: targetDir, files: all, mode: "export" };
  }

  // Learner / guest fallback when /export returns 403 Forbidden.
  onProgress?.("Loading class structure...");
  const course = await client.getCourse(courseId);
  const actualSlug = sanitizeSegment(course.slug || slug, "class");
  const actualDir = path.join(destDir, actualSlug);
  fs.mkdirSync(actualDir, { recursive: true });
  const files: string[] = [];

  if (course.deployment?.guide?.trim()) {
    const depFile = path.join(actualDir, "deployment.md");
    writeTextFile(depFile, course.deployment.guide);
    files.push("deployment.md");
  }

  const written: WrittenGuide[] = course.deployment?.guide?.trim() ? [{ file: "deployment.md" }] : [];
  for (const req of course.setupRequirements ?? []) {
    if (!req.guidePath) continue;
    onProgress?.(`Downloading setup guide "${req.title}"...`);
    const setup = await client.getSetupGuide(courseId, req.number);
    const setupDir = path.join(actualDir, "setup", setupSegment(req));
    written.push({ file: `setup/${setupSegment(req)}/README.md`, downloads: setup.downloads }, ...textsOf(`setup/${setupSegment(req)}`, setup.downloads));
    const setupFile = path.join(setupDir, "README.md");
    writeTextFile(setupFile, setup.markdownContent || `# ${setup.title}\n`);
    files.push(toRelPosix(actualDir, setupFile));
    const found: WrittenGuide[] = [];
    const taken = await downloadItemAssets(client, setup.downloads ?? [], setupDir, onProgress, found);
    files.push(...taken.map((f) => toRelPosix(actualDir, path.join(setupDir, f))));
    written.push(...below(`setup/${setupSegment(req)}`, found));
  }

  const modules: ModuleDetail[] = [];
  for (const m of course.modules) {
    onProgress?.(`Loading module ${m.sequence}: ${m.title}...`);
    const mod = await client.getModule(m.id);
    const texts: WrittenGuide[] = [];
    const res = await writeModuleContent(client, actualSlug, mod, destDir, texts, onProgress);
    files.push(...res.files.map((f) => toRelPosix(actualDir, path.join(res.rootDir, ...f.split("/")))));
    modules.push(mod);
    written.push(...guidesOfModule(mod), ...texts);
  }

  // Last, so that every guide and download of the class is there to link to.
  onProgress?.("Linking guides...");
  const linked = { client, courseId, courseSlug: actualSlug, classDir: actualDir, onDisk: onDisk && path.join(onDisk, actualSlug) };
  files.push(...(await linkGuides({ ...linked, written, modules })));

  return { rootDir: actualDir, files: Array.from(new Set(files)), mode: "learner" };
}
