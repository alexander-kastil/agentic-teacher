// Where the parts of a class lie below its folder. No vscode import: unit-testable with node:test.
import * as path from "node:path";
import type { DownloadLink } from "./classClient";

const DOWNLOADS = "class-builder/downloads/";

/** The path in the repository of what a download brings, and whether that is a folder. */
export function repoOf({ url, name }: DownloadLink): { path: string; folder: boolean } | undefined {
  let address = url.split(/[?#]/)[0];
  try {
    address = decodeURIComponent(address);
  } catch {}
  const at = address.indexOf(DOWNLOADS);
  if (at < 0) return undefined;
  const found = address.slice(at + DOWNLOADS.length);
  const folder = /\.zip$/i.test(found) && !/\.zip$/i.test(name);
  return { path: folder ? found.slice(0, -4) : found, folder };
}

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

export type Kind = "demo" | "lab";
type Numbered = { slug?: string; sequence: number };

/** The slug of a module, or its number where it has none. */
export const moduleName = (module: Numbered): string => module.slug || `module-${String(module.sequence).padStart(2, "0")}`;

/** The folder of a module under the one of its class. */
export const moduleSegment = (module: Numbered): string => sanitizeSegment(moduleName(module), `module-${module.sequence}`);

/**
 * The folder of a lab or demo under the one of its module. Where the server gives several of a module's the same slug, each has
 * its number in front, so that none is written over another. `siblings` are the module's demos or labs, whichever the item is.
 */
export function itemPath(kind: Kind, item: Numbered, siblings: Numbered[] = []): string {
  const number = (n: number) => String(n).padStart(2, "0");
  const segment = (entry: Numbered) => sanitizeSegment(entry.slug || `${kind}-${number(entry.sequence)}`, `${kind}-${entry.sequence}`);
  const own = segment(item);
  const repeats = siblings.filter((s) => segment(s).toLowerCase() === own.toLowerCase()).length > 1;
  return `${kind === "lab" ? "labs" : "demos"}/${repeats ? `${number(item.sequence)}-` : ""}${own}`;
}

/**
 * The name a downloaded file has in the folder of its guide. A readme from beside the guide is not README.md there, which on
 * Windows would be the guide itself: it carries the name of the folder it comes from.
 */
export function downloadName(name: string, repoPath: string): string {
  const safe = sanitizeSegment(name, "asset");
  return safe.toLowerCase() === "readme.md" ? `${path.posix.basename(path.posix.dirname(repoPath)) || "class"}-${safe}` : safe;
}

/** The folder of a setup guide under `setup`. */
export const setupSegment = (requirement: { number: number; title: string }): string =>
  `${String(requirement.number).padStart(2, "0")}-${sanitizeSegment(requirement.title, `setup-${requirement.number}`)}`;
