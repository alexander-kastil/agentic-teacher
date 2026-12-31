import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  BoughtModule,
  ClassBuilderClient,
  CourseDetail,
  CourseSummary,
  DemoSummary,
  DownloadLink,
  HttpError,
  InstructionSummary,
  LabSummary,
  ModuleDetail,
  ModuleSummary,
  QuizSummary,
} from "./classClient";
import {
  DownloadResult,
  downloadAsset,
  downloadClass,
  downloadClassAssets,
  downloadDemoOrLab,
  downloadModule,
  sanitizeSegment,
} from "./classDownloader";
import { appPage, parseInvitationLink } from "./invitationLink";
import { SessionManager } from "./authFlow";
import { findChanged, placeFiles } from "./placeFiles";

/** What the target folder of a download is made of. */
type CourseRef = Pick<CourseSummary, "slug">;
type ModuleRef = Pick<ModuleSummary, "slug" | "sequence">;

export type ClassTreeNode =
  | { type: "course"; course: CourseSummary }
  | { type: "module"; course: CourseSummary; module: ModuleSummary }
  | { type: "bought"; module: BoughtModule }
  | { type: "quiz"; quiz: QuizSummary; url?: string }
  | { type: "instruction"; instruction: InstructionSummary; url?: string }
  | { type: "demo"; course: CourseRef; module: ModuleRef; moduleDetail: ModuleDetail; demo: DemoSummary }
  | { type: "lab"; course: CourseRef; module: ModuleRef; moduleDetail: ModuleDetail; lab: LabSummary }
  | {
      type: "asset";
      course: CourseRef;
      module: ModuleRef;
      itemKind: "demo" | "lab";
      item: DemoSummary | LabSummary;
      download: DownloadLink;
    };

function countSummary(parts: Array<[number, string, string]>): string {
  return parts
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
    .join(" · ");
}

export class ClassesProvider implements vscode.TreeDataProvider<ClassTreeNode> {
  private readonly changed = new vscode.EventEmitter<ClassTreeNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  private coursesCache: CourseSummary[] | null = null;
  private readonly courseDetailCache = new Map<string, CourseDetail>();
  private readonly moduleDetailCache = new Map<string, ModuleDetail>();

  constructor(private readonly sessions: SessionManager) {
    sessions.onDidChange(() => this.refresh());
  }

  refresh(): void {
    this.coursesCache = null;
    this.courseDetailCache.clear();
    this.moduleDetailCache.clear();
    this.changed.fire(undefined);
  }

  async loadCourses(client: ClassBuilderClient): Promise<CourseSummary[]> {
    if (!this.coursesCache) {
      this.coursesCache = await client.listCourses();
    }
    return this.coursesCache;
  }

  async loadCourseDetail(client: ClassBuilderClient, courseId: string): Promise<CourseDetail> {
    let detail = this.courseDetailCache.get(courseId);
    if (!detail) {
      detail = await client.getCourse(courseId);
      this.courseDetailCache.set(courseId, detail);
    }
    return detail;
  }

  async loadModuleDetail(client: ClassBuilderClient, moduleId: string): Promise<ModuleDetail> {
    let detail = this.moduleDetailCache.get(moduleId);
    if (!detail) {
      detail = await client.getModule(moduleId);
      this.moduleDetailCache.set(moduleId, detail);
    }
    return detail;
  }

  /** Everything a guest holds, in the order of My Learnings in the web app. A list that fails leaves the others standing. */
  private async loadLearnings(client: ClassBuilderClient): Promise<ClassTreeNode[]> {
    const lists: Record<string, Promise<ClassTreeNode[]>> = {
      classes: this.loadCourses(client).then((courses) => courses.map((course) => ({ type: "course", course }))),
      modules: client.listBoughtModules().then((modules) => modules.map((module) => ({ type: "bought", module }))),
      quizzes: client.listQuizzes().then((quizzes) =>
        quizzes.map((quiz) => ({ type: "quiz", quiz, url: appPage(client.serverUrl, quiz.runsOnly ? `/quizzes/settings/${quiz.id}/runs` : `/quizzes/${quiz.id}`) })),
      ),
      instructions: client.listInstructions().then((instructions) =>
        instructions
          .filter((instruction) => instruction.shared === true)
          .map((instruction) => ({ type: "instruction", instruction, url: appPage(client.serverUrl, `/instructions/${instruction.id}`) })),
      ),
    };
    const results = await Promise.allSettled(Object.values(lists));
    const errors = results.map((r) => (r.status === "rejected" ? r.reason : undefined));
    const expired = errors.find((err) => err instanceof HttpError && err.status === 401);
    if (expired) throw expired;
    const failed = Object.keys(lists).filter((_, i) => results[i].status === "rejected");
    if (failed.length > 0) void vscode.window.showErrorMessage(failed.map((name) => `Could not load the ${name}.`).join(" "));
    return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  }

  async getChildren(node?: ClassTreeNode): Promise<ClassTreeNode[]> {
    const client = await this.sessions.getClient();
    if (!client) return [];

    try {
      if (!node) {
        if (client.currentSession.isGuest) return await this.loadLearnings(client);
        const courses = await this.loadCourses(client);
        return courses.map((course) => ({ type: "course", course }));
      }
      if (node.type === "course") {
        const detail = await this.loadCourseDetail(client, node.course.id);
        return detail.modules.map((module) => ({ type: "module", course: node.course, module }));
      }
      if (node.type === "module" || node.type === "bought") {
        const detail = await this.loadModuleDetail(client, node.module.id);
        const { course, module } = node.type === "module" ? node : { course: { slug: detail.courseSlug }, module: detail };
        const demos: ClassTreeNode[] = (detail.demos ?? []).map((demo) => ({
          type: "demo",
          course,
          module,
          moduleDetail: detail,
          demo,
        }));
        const labs: ClassTreeNode[] = (detail.labs ?? []).map((lab) => ({
          type: "lab",
          course,
          module,
          moduleDetail: detail,
          lab,
        }));
        return [...demos, ...labs];
      }
      if (node.type === "demo") {
        return (node.demo.downloads ?? []).map((download) => ({
          type: "asset",
          course: node.course,
          module: node.module,
          itemKind: "demo",
          item: node.demo,
          download,
        }));
      }
      if (node.type === "lab") {
        return (node.lab.downloads ?? []).map((download) => ({
          type: "asset",
          course: node.course,
          module: node.module,
          itemKind: "lab",
          item: node.lab,
          download,
        }));
      }
      return [];
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        await this.sessions.signOut();
        void vscode.window.showWarningMessage("Session expired. Sign in again.");
        return [];
      }
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`Could not load classes: ${msg}`);
      return [];
    }
  }

  getTreeItem(node: ClassTreeNode): vscode.TreeItem {
    if (node.type === "course") {
      const c = node.course;
      const item = new vscode.TreeItem(c.title, c.moduleCount > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
      item.description = countSummary([
        [c.moduleCount, "module", "modules"],
        [c.demoCount, "demo", "demos"],
        [c.labCount, "lab", "labs"],
      ]);
      item.tooltip = c.title;
      item.iconPath = new vscode.ThemeIcon("book");
      item.contextValue = "course";
      return item;
    }
    if (node.type === "module") {
      const m = node.module;
      const hasItems = m.demoCount > 0 || m.labCount > 0 || m.demos.length > 0 || m.labs.length > 0;
      const item = new vscode.TreeItem(`${m.sequence}. ${m.title}`, hasItems ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
      item.description = countSummary([
        [m.demoCount || m.demos.length, "demo", "demos"],
        [m.labCount || m.labs.length, "lab", "labs"],
      ]);
      item.tooltip = m.title;
      item.iconPath = new vscode.ThemeIcon("folder");
      item.contextValue = "module";
      return item;
    }
    if (node.type === "bought") {
      const item = new vscode.TreeItem(node.module.title, vscode.TreeItemCollapsibleState.Collapsed);
      item.description = node.module.courseTitle;
      item.tooltip = node.module.title;
      item.iconPath = new vscode.ThemeIcon("folder");
      item.contextValue = "module";
      return item;
    }
    if (node.type === "quiz" || node.type === "instruction") {
      const isQuiz = node.type === "quiz";
      const title = isQuiz ? node.quiz.title : node.instruction.title;
      const item = new vscode.TreeItem(title, vscode.TreeItemCollapsibleState.None);
      item.description = isQuiz ? `${node.quiz.runsOnly ? "quiz runs" : "quiz"} · ${node.quiz.cardCount} ${node.quiz.cardCount === 1 ? "question" : "questions"}` : "instruction";
      item.tooltip = title;
      item.iconPath = new vscode.ThemeIcon(isQuiz ? "checklist" : "note");
      item.contextValue = node.type;
      if (node.url) item.command = { command: "vscode.open", title: "Open in Browser", arguments: [vscode.Uri.parse(node.url)] };
      return item;
    }
    if (node.type === "demo") {
      const d = node.demo;
      const dlCount = d.downloads?.length ?? 0;
      const item = new vscode.TreeItem(d.title, dlCount > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
      item.description = dlCount > 0 ? `demo · ${dlCount} ${dlCount === 1 ? "asset" : "assets"}` : "demo";
      item.tooltip = d.title;
      item.iconPath = new vscode.ThemeIcon("play-circle");
      item.contextValue = "demo";
      return item;
    }
    if (node.type === "lab") {
      const l = node.lab;
      const dlCount = l.downloads?.length ?? 0;
      const item = new vscode.TreeItem(l.title, dlCount > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
      item.description = dlCount > 0 ? `lab · ${dlCount} ${dlCount === 1 ? "asset" : "assets"}` : "lab";
      item.tooltip = l.title;
      item.iconPath = new vscode.ThemeIcon("beaker");
      item.contextValue = "lab";
      return item;
    }
    const dl = node.download;
    const item = new vscode.TreeItem(dl.name, vscode.TreeItemCollapsibleState.None);
    item.description = dl.kind;
    item.tooltip = `${dl.name} (${dl.kind})`;
    item.iconPath = new vscode.ThemeIcon(dl.kind === "starter" || dl.kind === "solution" ? "file-zip" : "file");
    item.contextValue = "asset";
    return item;
  }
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

function fileCount(count: number): string {
  return `${count} ${count === 1 ? "file" : "files"}`;
}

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

export function registerClassCommands(
  context: vscode.ExtensionContext,
  sessions: SessionManager,
  provider: ClassesProvider,
): void {
  /** Downloads into a staging folder first, so a failed download or an unanswered question leaves destDir as it was. */
  const runDownload = async (
    title: string,
    destDir: string,
    ask: boolean,
    work: (stageDir: string, report: (message: string) => void) => Promise<DownloadResult>,
  ): Promise<DownloadResult | undefined> => {
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "class-teacher-"));
    try {
      const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title, cancellable: false },
        (progress) => work(stageDir, (message) => progress.report({ message })),
      );
      const changed = findChanged(stageDir, destDir);
      const answer = changed.length > 0 && ask ? await askAboutChanged(changed, destDir) : "keep";
      if (!answer) return undefined;
      const kept = answer === "keep" ? changed.map((rel) => path.join(destDir, rel)) : [];
      placeFiles(stageDir, destDir, answer === "replace" ? changed : []);

      const inDest = (staged: string) => path.join(destDir, path.relative(stageDir, staged));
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
        await sessions.signOut();
        void vscode.window.showWarningMessage("Session expired. Sign in again.");
        return undefined;
      }
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`${title} failed: ${msg}`);
      return undefined;
    } finally {
      await fs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("agenticTeacher.signIn", async (serverUrl?: string) => {
      const session = await sessions.signIn(typeof serverUrl === "string" ? serverUrl : undefined);
      if (session) {
        provider.refresh();
        void vscode.window.showInformationMessage(`Signed in${session.userName ? ` as ${session.userName}` : ""}.`);
      }
      return session;
    }),
    vscode.commands.registerCommand("agenticTeacher.addInvitation", async (linkArg?: string) => {
      const problem = (value: string) => {
        try {
          parseInvitationLink(value);
          return null;
        } catch (err) {
          return err instanceof Error ? err.message : String(err);
        }
      };
      const link =
        typeof linkArg === "string"
          ? linkArg
          : await vscode.window.showInputBox({
              title: "Add Invitation Link",
              prompt: "Paste the link from your invitation",
              placeHolder: "https://class-builder.app/einladung#...",
              ignoreFocusOut: true,
              validateInput: (value) => (value.trim() ? problem(value) : null),
            });
      if (!link?.trim()) return null;
      const session = await sessions.addInvitation(parseInvitationLink(link));
      if (session) provider.refresh();
      return session;
    }),
    vscode.commands.registerCommand("agenticTeacher.signOut", async () => {
      await sessions.signOut();
      provider.refresh();
      void vscode.window.showInformationMessage("Signed out.");
    }),
    vscode.commands.registerCommand("agenticTeacher.refreshClasses", () => {
      provider.refresh();
    }),
    vscode.commands.registerCommand("agenticTeacher.downloadClass", async (arg?: ClassTreeNode, destDirArg?: string) => {
      const client = await ensureClient(sessions);
      if (!client) return undefined;
      const course = arg?.type === "course" ? arg.course : await pickCourse(provider, client);
      if (!course) return undefined;
      const destDir = await resolveDestDir(typeof destDirArg === "string" ? destDirArg : undefined);
      if (!destDir) return undefined;
      const result = await runDownload(`Download Class: ${course.title}`, destDir, !destDirArg, (stageDir, report) =>
        downloadClass(client, course.id, course.slug, stageDir, report),
      );
      if (result && !destDirArg) await announceDownload(course.title, result);
      return result;
    }),
    vscode.commands.registerCommand("agenticTeacher.downloadClassAssets", async (arg?: ClassTreeNode, destDirArg?: string) => {
      const client = await ensureClient(sessions);
      if (!client) return undefined;
      const course = arg?.type === "course" ? arg.course : await pickCourse(provider, client);
      if (!course) return undefined;
      const destDir = await resolveDestDir(typeof destDirArg === "string" ? destDirArg : undefined);
      if (!destDir) return undefined;
      const result = await runDownload(`Download Demo & Lab Assets: ${course.title}`, destDir, !destDirArg, (stageDir, report) =>
        downloadClassAssets(client, course.id, course.slug, stageDir, report),
      );
      if (result && !destDirArg) await announceDownload(`${course.title} assets`, result);
      return result;
    }),
    vscode.commands.registerCommand("agenticTeacher.downloadModule", async (arg?: ClassTreeNode, destDirArg?: string) => {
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
      const destDir = await resolveDestDir(typeof destDirArg === "string" ? destDirArg : undefined);
      if (!destDir) return undefined;
      const result = await runDownload(`Download Module: ${mod.title}`, destDir, !destDirArg, (stageDir, report) =>
        downloadModule(client, courseSlug, mod!.id, stageDir, report),
      );
      if (result && !destDirArg) await announceDownload(mod.title, result);
      return result;
    }),
    vscode.commands.registerCommand("agenticTeacher.downloadDemo", async (arg?: ClassTreeNode, destDirArg?: string) => {
      const client = await ensureClient(sessions);
      if (!client) return undefined;
      let courseSlug: string;
      let moduleSlug: string;
      let demo: DemoSummary;
      if (arg?.type === "demo") {
        courseSlug = arg.course.slug;
        moduleSlug = arg.module.slug || `module-${String(arg.module.sequence).padStart(2, "0")}`;
        demo = arg.demo;
      } else {
        const course = await pickCourse(provider, client);
        if (!course) return undefined;
        const mod = await pickModule(provider, client, course);
        if (!mod) return undefined;
        const detail = await provider.loadModuleDetail(client, mod.id);
        if (detail.demos.length === 0) {
          void vscode.window.showInformationMessage(`No demos in ${mod.title}.`);
          return undefined;
        }
        const picked = await vscode.window.showQuickPick(
          detail.demos.map((d) => ({ label: d.title, description: d.slug, demo: d })),
          { placeHolder: "Select a demo" },
        );
        if (!picked) return undefined;
        courseSlug = course.slug;
        moduleSlug = mod.slug || `module-${String(mod.sequence).padStart(2, "0")}`;
        demo = picked.demo;
      }
      const destDir = await resolveDestDir(typeof destDirArg === "string" ? destDirArg : undefined);
      if (!destDir) return undefined;
      const result = await runDownload(`Download Demo: ${demo.title}`, destDir, !destDirArg, (stageDir, report) =>
        downloadDemoOrLab(client, "demo", courseSlug, moduleSlug, demo, stageDir, { includeAssets: true, onProgress: report }),
      );
      if (result && !destDirArg) await announceDownload(demo.title, result, true);
      return result;
    }),
    vscode.commands.registerCommand("agenticTeacher.downloadLab", async (arg?: ClassTreeNode, destDirArg?: string) => {
      const client = await ensureClient(sessions);
      if (!client) return undefined;
      let courseSlug: string;
      let moduleSlug: string;
      let lab: LabSummary;
      if (arg?.type === "lab") {
        courseSlug = arg.course.slug;
        moduleSlug = arg.module.slug || `module-${String(arg.module.sequence).padStart(2, "0")}`;
        lab = arg.lab;
      } else {
        const course = await pickCourse(provider, client);
        if (!course) return undefined;
        const mod = await pickModule(provider, client, course);
        if (!mod) return undefined;
        const detail = await provider.loadModuleDetail(client, mod.id);
        if (detail.labs.length === 0) {
          void vscode.window.showInformationMessage(`No labs in ${mod.title}.`);
          return undefined;
        }
        const picked = await vscode.window.showQuickPick(
          detail.labs.map((l) => ({ label: l.title, description: l.slug, lab: l })),
          { placeHolder: "Select a lab" },
        );
        if (!picked) return undefined;
        courseSlug = course.slug;
        moduleSlug = mod.slug || `module-${String(mod.sequence).padStart(2, "0")}`;
        lab = picked.lab;
      }
      const destDir = await resolveDestDir(typeof destDirArg === "string" ? destDirArg : undefined);
      if (!destDir) return undefined;
      const result = await runDownload(`Download Lab: ${lab.title}`, destDir, !destDirArg, (stageDir, report) =>
        downloadDemoOrLab(client, "lab", courseSlug, moduleSlug, lab, stageDir, { includeAssets: true, onProgress: report }),
      );
      if (result && !destDirArg) await announceDownload(lab.title, result, true);
      return result;
    }),
    vscode.commands.registerCommand("agenticTeacher.downloadAsset", async (arg?: ClassTreeNode, destDirArg?: string) => {
      const client = await ensureClient(sessions);
      if (!client) return undefined;
      if (arg?.type !== "asset") {
        void vscode.window.showWarningMessage("Select an asset in the Classes view first.");
        return undefined;
      }
      const baseDir = await resolveDestDir(typeof destDirArg === "string" ? destDirArg : undefined);
      if (!baseDir) return undefined;
      const modSlug = sanitizeSegment(arg.module.slug || `module-${String(arg.module.sequence).padStart(2, "0")}`, `module-${arg.module.sequence}`);
      const itemSlug = sanitizeSegment(arg.item.slug || `${arg.itemKind}-${arg.item.sequence}`, `${arg.itemKind}-${arg.item.sequence}`);
      const itemPath = path.join(
        sanitizeSegment(arg.course.slug, "class"),
        modSlug,
        arg.itemKind === "lab" ? "labs" : "demos",
        itemSlug,
      );
      const result = await runDownload(`Download Asset: ${arg.download.name}`, baseDir, !destDirArg, (stageDir, report) =>
        downloadAsset(client, arg.download, path.join(stageDir, itemPath), report),
      );
      if (result && !destDirArg) await announceDownload(arg.download.name, result);
      return result;
    }),
  );
}
