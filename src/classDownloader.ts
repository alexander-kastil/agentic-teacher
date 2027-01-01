// Pure Node.js downloader for classes, modules, demos, labs, and demo/lab assets.
import * as fs from "node:fs";
import * as path from "node:path";
import { ClassBuilderClient, DemoSummary, DownloadLink, LabSummary, ModuleDetail } from "./classClient";
import { extractZip, isExtractableZipName, isZipBuffer, plannedFiles } from "./zipExtract";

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

/** Converts a slug or file name into a safe single filesystem segment. */
export function sanitizeSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|\0]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/\.+$/g, "")
    .replace(/^\.+/g, "")
    .trim();
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : fallback;
}

type Kind = "demo" | "lab";
type Numbered = { slug?: string; sequence: number };

/** The slug of a module, or its number where it has none. */
export const moduleName = (module: Numbered): string => module.slug || `module-${String(module.sequence).padStart(2, "0")}`;

/** The folder of a module under the one of its class. */
export const moduleSegment = (module: Numbered): string => sanitizeSegment(moduleName(module), `module-${module.sequence}`);

/** The folder of a lab or demo under the one of its module. */
export const itemPath = (kind: Kind, item: Numbered, name = item.slug || `${kind}-${item.sequence}`): string =>
  path.join(kind === "lab" ? "labs" : "demos", sanitizeSegment(name, `${kind}-${item.sequence}`));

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

  const safeName = sanitizeSegment(download.name || effectiveName, "asset");
  fs.writeFileSync(path.join(destDir, safeName), buffer);
  return { rootDir: destDir, files: [safeName] };
}

/**
 * All downloads of one lab or demo into its folder, the same by every way it is downloaded. A starter and a solution whose files
 * would land on each other get a folder each. Returns the files, relative to itemDir.
 */
export async function downloadItemAssets(
  client: ClassBuilderClient,
  downloads: DownloadLink[],
  itemDir: string,
  onProgress?: ProgressCallback,
): Promise<string[]> {
  const assets: Array<Awaited<ReturnType<typeof fetchAsset>>> = [];
  for (const download of downloads) assets.push(await fetchAsset(client, download, onProgress));

  const pair = ["starter", "solution"].map((kind) => assets.filter((a) => a.archive && a.download.kind === kind));
  const [starter, solution] = pair.map((half) => new Set(half.flatMap((a) => plannedFiles(a.buffer, itemDir))));
  const apart = [...starter].some((file) => solution.has(file));

  return assets.flatMap((asset) => {
    const own = apart && pair.flat().includes(asset) ? asset.download.kind : "";
    return writeAsset(asset, path.join(itemDir, own)).files.map((f) => (own ? `${own}/${f}` : f));
  });
}

/** Downloads a single lab or demo markdown guide and (by default) extracts all of its starter/solution/file assets beside it. */
export async function downloadDemoOrLab(
  client: ClassBuilderClient,
  kind: "lab" | "demo",
  courseSlug: string,
  moduleSlug: string,
  item: LabSummary | DemoSummary,
  destDir: string,
  options: { includeAssets?: boolean; onProgress?: ProgressCallback } = {},
): Promise<DownloadResult> {
  const { includeAssets = true, onProgress } = options;
  onProgress?.(`Downloading ${kind} "${item.title}"...`);
  const detail = kind === "lab" ? await client.getLab(item.id) : await client.getDemo(item.id);
  const itemDir = path.join(
    destDir,
    sanitizeSegment(courseSlug, "class"),
    sanitizeSegment(moduleSlug, "module"),
    itemPath(kind, item, item.slug || `${kind}-${String(item.sequence).padStart(2, "0")}`),
  );
  fs.mkdirSync(itemDir, { recursive: true });

  const files: string[] = [];
  const guideFile = path.join(itemDir, "README.md");
  const content = detail.markdownContent?.trim() ? detail.markdownContent : `# ${detail.title}\n`;
  writeTextFile(guideFile, content);
  files.push("README.md");

  if (includeAssets) files.push(...(await downloadItemAssets(client, item.downloads ?? [], itemDir, onProgress)));

  return { rootDir: itemDir, guideFile, files };
}

/** Downloads one module: its knowledge markdown, every demo guide + assets, and every lab guide + assets. */
export async function downloadModule(
  client: ClassBuilderClient,
  courseSlug: string,
  moduleId: string,
  destDir: string,
  onProgress?: ProgressCallback,
): Promise<DownloadResult> {
  onProgress?.("Loading module details...");
  const mod = await client.getModule(moduleId);
  return writeModuleContent(client, courseSlug || mod.courseSlug, mod, destDir, onProgress);
}

async function writeModuleContent(
  client: ClassBuilderClient,
  courseSlug: string,
  mod: ModuleDetail,
  destDir: string,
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
    const res = await downloadDemoOrLab(client, kind, courseSlug, modSlug, item, destDir, { onProgress });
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
): Promise<DownloadResult> {
  onProgress?.("Loading class modules...");
  const course = await client.getCourse(courseId);
  const slug = sanitizeSegment(course.slug || courseSlug, "class");
  const targetDir = path.join(destDir, slug);
  fs.mkdirSync(targetDir, { recursive: true });

  // Item by item and not from <slug>-assets.zip, which keeps the repository's paths: a lab lands where it does when taken alone.
  const files: string[] = [];
  for (const mod of await Promise.all(course.modules.map((m) => client.getModule(m.id)))) {
    for (const { kind, item } of itemsOf(mod)) {
      const itemDir = path.join(targetDir, moduleSegment(mod), itemPath(kind, item));
      const taken = await downloadItemAssets(client, item.downloads ?? [], itemDir, onProgress);
      files.push(...taken.map((f) => toRelPosix(targetDir, path.join(itemDir, f))));
    }
  }

  return { rootDir: targetDir, files };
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

  for (const req of course.setupRequirements ?? []) {
    if (!req.guidePath) continue;
    onProgress?.(`Downloading setup guide "${req.title}"...`);
    const setup = await client.getSetupGuide(courseId, req.number);
    const setupName = sanitizeSegment(req.title, `setup-${req.number}`);
    const setupDir = path.join(actualDir, "setup", `${String(req.number).padStart(2, "0")}-${setupName}`);
    const setupFile = path.join(setupDir, "README.md");
    writeTextFile(setupFile, setup.markdownContent || `# ${setup.title}\n`);
    files.push(toRelPosix(actualDir, setupFile));
    for (const dl of setup.downloads ?? []) {
      const res = await downloadAsset(client, dl, setupDir, onProgress);
      files.push(...res.files.map((f) => toRelPosix(actualDir, path.join(res.rootDir, f))));
    }
  }

  for (const m of course.modules) {
    onProgress?.(`Loading module ${m.sequence}: ${m.title}...`);
    const res = await writeModuleContent(client, actualSlug, await client.getModule(m.id), destDir, onProgress);
    files.push(...res.files.map((f) => toRelPosix(actualDir, path.join(res.rootDir, ...f.split("/")))));
  }

  return { rootDir: actualDir, files: Array.from(new Set(files)), mode: "learner" };
}
