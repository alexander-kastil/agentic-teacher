// Moves a finished download from its staging folder into the workspace without losing the learner's own work.
import * as fs from "node:fs";
import * as path from "node:path";

interface Entry {
  rel: string;
  isFolder: boolean;
}

function listEntries(dir: string, prefix = ""): Entry[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix + entry.name;
    const isFolder = entry.isDirectory();
    return [{ rel, isFolder }, ...(isFolder ? listEntries(path.join(dir, entry.name), `${rel}/`) : [])];
  });
}

/** Names the staged files that exist in the destination with other content. Writes nothing. */
export function findChanged(stageDir: string, destDir: string): string[] {
  return listEntries(stageDir)
    .filter(({ rel, isFolder }) => {
      const source = path.join(stageDir, rel);
      const target = path.join(destDir, rel);
      const stat = fs.statSync(target, { throwIfNoEntry: false });
      if (!stat) return false;
      if (stat.isDirectory() !== isFolder) {
        throw new Error(`There is a ${isFolder ? "file" : "folder"} at ${target}. Rename it and download again.`);
      }
      return !isFolder && (stat.size !== fs.statSync(source).size || !fs.readFileSync(source).equals(fs.readFileSync(target)));
    })
    .map(({ rel }) => rel);
}

/** Copies what is missing in the destination, and the files named in replace. Every other file stays as it is. */
export function placeFiles(stageDir: string, destDir: string, replace: string[] = []): void {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = listEntries(stageDir);
  for (const { rel, isFolder } of entries) {
    const target = path.join(destDir, rel);
    if (isFolder) fs.mkdirSync(target, { recursive: true });
    else if (replace.includes(rel) || !fs.existsSync(target)) fs.copyFileSync(path.join(stageDir, rel), target);
  }
  // VS Code joins a folder that holds only one folder with that folder into one Explorer row.
  for (const { rel } of entries.filter((entry) => entry.isFolder)) {
    const folder = path.join(destDir, rel);
    const held = fs.readdirSync(folder, { withFileTypes: true });
    if (held.length === 1 && held[0].isDirectory()) fs.writeFileSync(path.join(folder, ".gitkeep"), "");
  }
}
