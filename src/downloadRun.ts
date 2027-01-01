// One download as the person sees it: the folder, the progress, the question about their own files and the message.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { SessionManager } from "./authFlow";
import { HttpError } from "./classClient";
import type { DownloadResult } from "./classDownloader";
import { sessionExpired } from "./classesTree";
import { isEarlierForm } from "./guideLinks";
import { findChanged, placeFiles } from "./placeFiles";

export interface Download {
  /** The progress notification, and the start of a failure message. */
  title: string;
  /** What was downloaded, in the message at the end. */
  label: string;
  openGuide?: boolean;
  /** Writes everything into the staging folder. destDir is where it goes, to link to what already lies there. */
  work(stageDir: string, report: (message: string) => void, destDir: string): Promise<DownloadResult>;
}

async function resolveDestDir(explicitDestDir?: string): Promise<string | undefined> {
  if (explicitDestDir) return explicitDestDir;
  const folders = vscode.workspace.workspaceFolders;
  if (folders && folders.length === 1) return folders[0].uri.fsPath;
  if (folders && folders.length > 1) {
    const picks: Array<vscode.QuickPickItem & { folder?: string }> = [
      ...folders.map((f) => ({ label: f.name, description: f.uri.fsPath, folder: f.uri.fsPath })),
      { label: "Choose folder...", description: "Select another directory" },
    ];
    const picked = await vscode.window.showQuickPick(picks, { placeHolder: "Select download folder" });
    if (!picked) return undefined;
    if (picked.folder) return picked.folder;
  }
  const chosen = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: "Select Folder",
  });
  return chosen?.[0]?.fsPath;
}

const fileCount = (count: number): string => `${count} ${count === 1 ? "file" : "files"}`;

/** Asks once what happens to files that differ from the download. Undefined means cancel. */
async function askAboutChanged(changed: string[], destDir: string): Promise<"keep" | "replace" | undefined> {
  const keep = "Keep My Files";
  const replace = "Replace";
  const shown = changed.slice(0, 5);
  const more = changed.length - shown.length;
  const answer = await vscode.window.showWarningMessage(
    `${fileCount(changed.length)} in ${path.basename(destDir)} ${changed.length === 1 ? "differs" : "differ"} from the download.`,
    { modal: true, detail: [...shown, ...(more > 0 ? [`and ${more} more`] : [])].join("\n") },
    keep,
    replace,
  );
  if (!answer) return undefined;
  return answer === replace ? "replace" : "keep";
}

async function announceDownload(label: string, result: DownloadResult, openGuide = false): Promise<void> {
  if (openGuide && result.guideFile) {
    await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(result.guideFile));
  }
  const kept = result.kept ? ` Kept ${fileCount(result.kept)} of yours.` : "";
  const action = await vscode.window.showInformationMessage(
    `Downloaded ${label} (${fileCount(result.files.length)}) to ${result.rootDir}.${kept}`,
    "Reveal Folder",
  );
  if (action === "Reveal Folder") {
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(result.rootDir));
  }
}

/** Downloads into a staging folder first, so a failed download or an unanswered question leaves destDir as it was. */
async function staged(sessions: SessionManager, { title, work }: Download, destDir: string, ask: boolean): Promise<DownloadResult | undefined> {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "class-teacher-"));
  try {
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: false },
      (progress) => work(stageDir, (message) => progress.report({ message }), destDir),
    );
    const serverUrl = (await sessions.getSession())?.serverUrl ?? "";
    const text = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel), "utf8");
    const differing = findChanged(stageDir, destDir);
    // Guides an earlier download wrote with links it could not resolve yet are replaced, not asked about.
    const earlier = differing.filter((rel) => /\.md$/i.test(rel) && isEarlierForm(text(destDir, rel), text(stageDir, rel), serverUrl));
    const changed = differing.filter((rel) => !earlier.includes(rel));
    const answer = changed.length > 0 && ask ? await askAboutChanged(changed, destDir) : "keep";
    if (!answer) return undefined;
    const kept = answer === "keep" ? changed.map((rel) => path.join(destDir, rel)) : [];
    placeFiles(stageDir, destDir, [...earlier, ...(answer === "replace" ? changed : [])]);

    const inDest = (file: string) => path.join(destDir, path.relative(stageDir, file));
    const rootDir = inDest(result.rootDir);
    return {
      ...result,
      rootDir,
      guideFile: result.guideFile && inDest(result.guideFile),
      files: result.files.filter((rel) => !kept.includes(path.join(rootDir, rel))),
      kept: kept.length,
    };
  } catch (err) {
    if (err instanceof HttpError && err.status === 401) {
      await sessionExpired(sessions);
      return undefined;
    }
    const msg = err instanceof Error ? err.message : String(err);
    void vscode.window.showErrorMessage(`${title} failed: ${msg}`);
    return undefined;
  } finally {
    await fs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** A folder given by the caller asks nothing and says nothing; without one the person picks it and is told what happened. */
export async function downloadInto(sessions: SessionManager, destDirArg: unknown, download: Download): Promise<DownloadResult | undefined> {
  const given = typeof destDirArg === "string" && destDirArg ? destDirArg : undefined;
  const destDir = await resolveDestDir(given);
  if (!destDir) return undefined;
  const result = await staged(sessions, download, destDir, !given);
  if (result && !given) await announceDownload(download.label, result, download.openGuide);
  return result;
}
