// Pure Node.js downloader for classes, modules, demos, labs, and demo/lab assets.
import * as fs from "node:fs";
import * as path from "node:path";
import { ClassBuilderClient, DemoSummary, DownloadLink, LabSummary, ModuleDetail } from "./classClient";
import { extractZip, isExtractableZipName, isZipBuffer } from "./zipExtract";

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
  onProgress?.(`Downloading ${download.name}...`);
  const fetched = await client.downloadMedia(download.url);
  fs.mkdirSync(destDir, { recursive: true });

  const effectiveName = fetched.filename || download.name || "asset";
  if (shouldExtractArchive(effectiveName, fetched.buffer) || shouldExtractArchive(download.name, fetched.buffer)) {
    const extracted = extractZip(fetched.buffer, destDir);
    return { rootDir: destDir, files: extracted };
  }

  const safeName = sanitizeSegment(download.name || effectiveName, "asset");
  const target = path.join(destDir, safeName);
  fs.writeFileSync(target, fetched.buffer);
  return { rootDir: destDir, files: [safeName] };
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
  const itemFolder = sanitizeSegment(item.slug || `${kind}-${String(item.sequence).padStart(2, "0")}`, `${kind}-${item.sequence}`);
  const itemDir = path.join(
    destDir,
    sanitizeSegment(courseSlug, "class"),
    sanitizeSegment(moduleSlug, "module"),
    kind === "lab" ? "labs" : "demos",
    itemFolder,
  );
  fs.mkdirSync(itemDir, { recursive: true });

  const files: string[] = [];
  const guideFile = path.join(itemDir, "README.md");
  const content = detail.markdownContent?.trim() ? detail.markdownContent : `# ${detail.title}\n`;
  writeTextFile(guideFile, content);
  files.push("README.md");

  if (includeAssets && item.downloads && item.downloads.length > 0) {
    for (const asset of item.downloads) {
      const res = await downloadAsset(client, asset, itemDir, onProgress);
      files.push(...res.files);
    }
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
): Promise<DownloadResult> {
  onProgress?.("Loading module details...");
  const mod = await client.getModule(moduleId);
  return writeModuleContent(client, courseSlug || mod.courseSlug, mod, destDir, true, onProgress);
}

async function writeModuleContent(
  client: ClassBuilderClient,
  courseSlug: string,
  mod: ModuleDetail,
  destDir: string,
  includeItemAssets: boolean,
  onProgress?: ProgressCallback,
): Promise<DownloadResult> {
  const modSlug = sanitizeSegment(mod.slug || `module-${String(mod.sequence).padStart(2, "0")}`, `module-${mod.sequence}`);
  const courseDir = path.join(destDir, sanitizeSegment(courseSlug, "class"));
  const modDir = path.join(courseDir, modSlug);
  fs.mkdirSync(modDir, { recursive: true });
  const files: string[] = [];

  if (mod.knowledgeMarkdown?.trim()) {
    const knowledgeFile = path.join(modDir, "knowledge.md");
    writeTextFile(knowledgeFile, mod.knowledgeMarkdown);
    files.push(toRelPosix(modDir, knowledgeFile));
  }

  for (const demo of mod.demos ?? []) {
    const res = await downloadDemoOrLab(client, "demo", courseSlug, modSlug, demo, destDir, {
      includeAssets: includeItemAssets,
      onProgress,
    });
    files.push(...res.files.map((f) => toRelPosix(modDir, path.join(res.rootDir, f))));
  }

  for (const lab of mod.labs ?? []) {
    const res = await downloadDemoOrLab(client, "lab", courseSlug, modSlug, lab, destDir, {
      includeAssets: includeItemAssets,
      onProgress,
    });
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

  const moduleDetails: ModuleDetail[] = [];
  let assetsUrl: string | null = null;
  for (const m of course.modules) {
    const detail = await client.getModule(m.id);
    moduleDetails.push(detail);
    if (!assetsUrl && detail.assetsUrl) {
      assetsUrl = detail.assetsUrl;
      break;
    }
  }

  if (assetsUrl) {
    onProgress?.("Downloading class demo & lab assets...");
    const fetched = await client.downloadMedia(assetsUrl);
    const extracted = extractZip(fetched.buffer, targetDir);
    return { rootDir: targetDir, files: extracted };
  }

  // Fallback when no combined <slug>-assets.zip exists: download each lab/demo asset individually.
  const files: string[] = [];
  const seen = new Set<string>();
  for (const mod of moduleDetails) {
    const modSlug = sanitizeSegment(mod.slug || `module-${String(mod.sequence).padStart(2, "0")}`, `module-${mod.sequence}`);
    const items: Array<{ kind: "demo" | "lab"; item: DemoSummary | LabSummary }> = [
      ...(mod.demos ?? []).map((item) => ({ kind: "demo" as const, item })),
      ...(mod.labs ?? []).map((item) => ({ kind: "lab" as const, item })),
    ];
    for (const { kind, item } of items) {
      const itemFolder = sanitizeSegment(item.slug || `${kind}-${item.sequence}`, `${kind}-${item.sequence}`);
      const itemDir = path.join(targetDir, modSlug, kind === "lab" ? "labs" : "demos", itemFolder);
      for (const dl of item.downloads ?? []) {
        if (seen.has(dl.url)) continue;
        seen.add(dl.url);
        const res = await downloadAsset(client, dl, itemDir, onProgress);
        files.push(...res.files.map((f) => toRelPosix(targetDir, path.join(res.rootDir, f))));
      }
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
      const extracted = extractZip(buf, parentDir);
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

  const moduleDetails: ModuleDetail[] = [];
  let assetsUrl: string | null = null;
  for (const m of course.modules) {
    onProgress?.(`Loading module ${m.sequence}: ${m.title}...`);
    const detail = await client.getModule(m.id);
    moduleDetails.push(detail);
    if (!assetsUrl && detail.assetsUrl) assetsUrl = detail.assetsUrl;
  }

  if (assetsUrl) {
    onProgress?.("Downloading and extracting demo & lab assets...");
    const assetsZip = await client.downloadMedia(assetsUrl);
    files.push(...extractZip(assetsZip.buffer, actualDir));
  }

  for (const detail of moduleDetails) {
    const res = await writeModuleContent(client, actualSlug, detail, destDir, !assetsUrl, onProgress);
    files.push(...res.files.map((f) => toRelPosix(actualDir, path.join(res.rootDir, ...f.split("/")))));
  }

  return { rootDir: actualDir, files: Array.from(new Set(files)), mode: "learner" };
}
