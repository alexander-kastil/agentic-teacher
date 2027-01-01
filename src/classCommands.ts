// The commands of the Classes view: signing in and out, and the downloads.
import * as path from "node:path";
import * as vscode from "vscode";
import { SessionManager } from "./authFlow";
import { ClassBuilderClient, CourseSummary, DemoSummary, DownloadLink, ModuleSummary } from "./classClient";
import {
  DownloadResult,
  ProgressCallback,
  downloadAsset,
  downloadClass,
  downloadClassAssets,
  downloadDemoOrLab,
  downloadItemAssets,
  downloadModule,
  itemPath,
  moduleName,
  moduleSegment,
  sanitizeSegment,
} from "./classDownloader";
import { ClassTreeNode, ClassesProvider } from "./classesTree";
import { parseConnectCode } from "./connectCode";
import { downloadInto } from "./downloadRun";
import { parseInvitationLink } from "./invitationLink";
import { downloadLabels, isPair } from "./resources";

type Kind = "demo" | "lab";

async function ensureClient(sessions: SessionManager): Promise<ClassBuilderClient | null> {
  const existing = await sessions.getClient();
  if (existing) return existing;
  const signedIn = await sessions.signIn();
  if (!signedIn) return null;
  return sessions.getClient();
}

async function pickCourse(provider: ClassesProvider, client: ClassBuilderClient): Promise<CourseSummary | undefined> {
  const courses = await provider.loadCourses(client);
  if (courses.length === 0) {
    void vscode.window.showInformationMessage("No classes available.");
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    courses.map((c) => ({ label: c.title, description: c.slug, course: c })),
    { placeHolder: "Select a class" },
  );
  return picked?.course;
}

async function pickModule(provider: ClassesProvider, client: ClassBuilderClient, course: CourseSummary): Promise<ModuleSummary | undefined> {
  const detail = await provider.loadCourseDetail(client, course.id);
  if (detail.modules.length === 0) {
    void vscode.window.showInformationMessage(`No modules in ${course.title}.`);
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    detail.modules.map((m) => ({ label: `${m.sequence}. ${m.title}`, description: m.slug, module: m })),
    { placeHolder: "Select a module" },
  );
  return picked?.module;
}

/** The given argument, or what the person pastes into the box; undefined when they give nothing. */
async function asked(argument: unknown, parse: (value: string) => unknown, options: vscode.InputBoxOptions): Promise<string | undefined> {
  const problem = (value: string) => {
    try {
      parse(value);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };
  const value =
    typeof argument === "string"
      ? argument
      : await vscode.window.showInputBox({ ...options, ignoreFocusOut: true, validateInput: (typed) => (typed.trim() ? problem(typed) : null) });
  return value?.trim() ? value : undefined;
}

export function registerClassCommands(context: vscode.ExtensionContext, sessions: SessionManager, provider: ClassesProvider): void {
  const register = (command: string, run: (...args: any[]) => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand(`agenticTeacher.${command}`, run));

  // A changed sign-in refreshes the view by itself (ClassesProvider).
  register("signIn", async (serverUrl?: string) => {
    const session = await sessions.signIn(typeof serverUrl === "string" ? serverUrl : undefined);
    if (session) void vscode.window.showInformationMessage(`Signed in${session.userName ? ` as ${session.userName}` : ""}.`);
    return session;
  });
  register("addInvitation", async (linkArg?: string) => {
    const link = await asked(linkArg, parseInvitationLink, {
      title: "Add Invitation Link",
      prompt: "Paste the link from your invitation",
      placeHolder: "https://class-builder.app/einladung#...",
    });
    if (!link) return null;
    const before = await sessions.getSession();
    const session = await sessions.addInvitation(parseInvitationLink(link));
    // A code that joins the signed-in guest leaves the sign-in as it is, so nothing else says there is more to show.
    if (session && session === before) provider.refresh();
    return session;
  });
  register("connectWithCode", async (codeArg?: string) => {
    const code = await asked(codeArg, parseConnectCode, { title: "Connect with Code", prompt: "Paste the code from your class", placeHolder: "G-XXXX-XXXX-XXXX" });
    if (!code) return null;
    const connected = await sessions.connectWithCode(parseConnectCode(code));
    if (!connected) return null;
    await vscode.commands.executeCommand("agenticTeacher.openInLearnings", { courseId: connected.courseId });
    return connected.session;
  });
  register("signOut", async () => {
    await sessions.signOut();
    void vscode.window.showInformationMessage("Signed out.");
  });
  register("refreshClasses", () => provider.refresh());

  /** A download of a whole class, picked from a list when no node names it. */
  const ofClass = (title: string, labelled: (course: CourseSummary) => string, take: typeof downloadClass) =>
    async (arg?: ClassTreeNode, destDirArg?: string) => {
      const client = await ensureClient(sessions);
      if (!client) return undefined;
      const course = arg?.type === "course" ? arg.course : await pickCourse(provider, client);
      if (!course) return undefined;
      return downloadInto(sessions, destDirArg, {
        title: `${title}: ${course.title}`,
        label: labelled(course),
        work: (stageDir, report) => take(client, course.id, course.slug, stageDir, report),
      });
    };
  register("downloadClass", ofClass("Download Class", (course) => course.title, downloadClass));
  register("downloadClassAssets", ofClass("Download Demo & Lab Assets", (course) => `${course.title} assets`, downloadClassAssets));

  register("downloadModule", async (arg?: ClassTreeNode, destDirArg?: string) => {
    const client = await ensureClient(sessions);
    if (!client) return undefined;
    let courseSlug = "";
    let mod: Pick<ModuleSummary, "id" | "title"> | undefined;
    if (arg?.type === "module") {
      courseSlug = arg.course.slug;
      mod = arg.module;
    } else if (arg?.type === "bought") {
      mod = arg.module;
    } else {
      const course = await pickCourse(provider, client);
      if (!course) return undefined;
      courseSlug = course.slug;
      mod = await pickModule(provider, client, course);
    }
    if (!mod) return undefined;
    const { id, title } = mod;
    return downloadInto(sessions, destDirArg, {
      title: `Download Module: ${title}`,
      label: title,
      work: (stageDir, report) => downloadModule(client, courseSlug, id, stageDir, report),
    });
  });

  /** The demo or lab of a node, or the one picked from a class and a module. */
  const pickEntry = async (client: ClassBuilderClient, kind: Kind) => {
    const course = await pickCourse(provider, client);
    if (!course) return undefined;
    const mod = await pickModule(provider, client, course);
    if (!mod) return undefined;
    const detail = await provider.loadModuleDetail(client, mod.id);
    const entries: DemoSummary[] = kind === "lab" ? detail.labs : detail.demos;
    if (entries.length === 0) {
      void vscode.window.showInformationMessage(`No ${kind}s in ${mod.title}.`);
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      entries.map((entry) => ({ label: entry.title, description: entry.slug, entry })),
      { placeHolder: `Select a ${kind}` },
    );
    return picked && { courseSlug: course.slug, module: mod, entry: picked.entry };
  };

  const ofEntry = (kind: Kind, noun: string) => async (arg?: ClassTreeNode, destDirArg?: string) => {
    const client = await ensureClient(sessions);
    if (!client) return undefined;
    const node = (arg?.type === "demo" || arg?.type === "lab") && arg.type === kind ? arg : undefined;
    const chosen = node ? { courseSlug: node.course.slug, module: node.module, entry: node.type === "demo" ? node.demo : node.lab } : await pickEntry(client, kind);
    if (!chosen) return undefined;
    const { courseSlug, module, entry } = chosen;
    return downloadInto(sessions, destDirArg, {
      title: `Download ${noun}: ${entry.title}`,
      label: entry.title,
      openGuide: true,
      work: (stageDir, report) =>
        downloadDemoOrLab(client, kind, courseSlug, moduleName(module), entry, stageDir, { includeAssets: true, onProgress: report }),
    });
  };
  register("downloadDemo", ofEntry("demo", "Demo"));
  register("downloadLab", ofEntry("lab", "Lab"));

  /** The folder of one lab or demo under the destination. */
  const folderOf = (course: { slug: string }, module: { slug: string; sequence: number }, kind: Kind, item: { slug: string; sequence: number }) =>
    path.join(sanitizeSegment(course.slug, "class"), moduleSegment(module), itemPath(kind, item));

  /** The icon on a lab or demo: its one file, starter and solution together, or the choice among its other files. */
  register("downloadFiles", async (arg?: ClassTreeNode, destDirArg?: string) => {
    if (arg?.type !== "demo" && arg?.type !== "lab") return undefined;
    const item = arg.type === "demo" ? arg.demo : arg.lab;
    const downloads = item.downloads ?? [];
    if (isPair(downloads)) {
      const client = await ensureClient(sessions);
      if (!client) return undefined;
      const folder = folderOf(arg.course, arg.module, arg.type, item);
      // One staging folder for all of them: one question.
      return downloadInto(sessions, destDirArg, {
        title: `Download ${arg.type === "lab" ? "Lab" : "Demo"} Files: ${item.title}`,
        label: item.title,
        work: async (stageDir: string, report: ProgressCallback): Promise<DownloadResult> => {
          const rootDir = path.join(stageDir, folder);
          return { rootDir, files: await downloadItemAssets(client, downloads, rootDir, report) };
        },
      });
    }
    const labels = downloadLabels(downloads);
    const picked: DownloadLink | undefined =
      downloads.length === 1
        ? downloads[0]
        : (await vscode.window.showQuickPick(downloads.map((download, i) => ({ label: labels[i], download })), { placeHolder: "Download" }))?.download;
    if (!picked) return undefined;
    const node: ClassTreeNode = { type: "asset", course: arg.course, module: arg.module, itemKind: arg.type, item, download: picked };
    return vscode.commands.executeCommand("agenticTeacher.downloadAsset", node, destDirArg);
  });
  register("downloadAsset", async (arg?: ClassTreeNode, destDirArg?: string) => {
    const client = await ensureClient(sessions);
    if (!client) return undefined;
    if (arg?.type !== "asset") {
      void vscode.window.showWarningMessage("Select an asset in the Classes view first.");
      return undefined;
    }
    const folder = folderOf(arg.course, arg.module, arg.itemKind, arg.item);
    return downloadInto(sessions, destDirArg, {
      title: `Download Asset: ${arg.download.name}`,
      label: arg.download.name,
      work: (stageDir, report) => downloadAsset(client, arg.download, path.join(stageDir, folder), report),
    });
  });
}
