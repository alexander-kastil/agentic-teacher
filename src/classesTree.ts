// The Classes view of the side bar, and the classes and modules it shares with My Learnings.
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
  resolveMediaUrl,
} from "./classClient";
import { ASSETS_LABEL, Choice, Resources, Section, loadResources, shownSections } from "./resources";
import { appPage } from "./invitationLink";
import { SessionManager } from "./authFlow";

/** What the target folder of a download is made of. */
type CourseRef = Pick<CourseSummary, "id" | "slug">;
type ModuleRef = Pick<ModuleSummary, "id" | "slug" | "sequence" | "labs" | "demos">;

/** A module with everything its resources show, for the tree and the page alike. */
export interface ModuleContext {
  server: string;
  detail: ModuleDetail;
  /** Left out for a module the person has without its class. */
  course?: CourseDetail;
  resources: Resources;
}

/** Where a press in the side bar leads in My Learnings. */
export interface LearningTarget {
  courseId: string;
  moduleId: string;
  choice: Choice;
}

/** What the entries under a module share. */
type InModule = { context: ModuleContext; course: CourseRef; module: ModuleRef; moduleDetail: ModuleDetail };

export type ResourceNode =
  | ({ type: "section"; section: Section } & InModule)
  | ({ type: "assets" } & InModule);

export type ClassTreeNode =
  | ResourceNode
  | { type: "course"; course: CourseSummary }
  | { type: "module"; course: CourseSummary; module: ModuleSummary }
  | { type: "bought"; module: BoughtModule }
  | { type: "quiz"; quiz: QuizSummary; url?: string }
  | { type: "instruction"; instruction: InstructionSummary; url?: string }
  | { type: "demo"; course: CourseRef; module: ModuleRef; moduleDetail: ModuleDetail; demo: DemoSummary; context: ModuleContext }
  | { type: "lab"; course: CourseRef; module: ModuleRef; moduleDetail: ModuleDetail; lab: LabSummary; context: ModuleContext }
  | {
      type: "asset";
      course: CourseRef;
      module: ModuleRef;
      itemKind: "demo" | "lab";
      item: DemoSummary | LabSummary;
      download: DownloadLink;
    };

/** What every request does when the server no longer takes the sign-in. */
export async function sessionExpired(sessions: SessionManager): Promise<void> {
  await sessions.signOut();
  void vscode.window.showWarningMessage("Session expired. Sign in again.");
}

function countSummary(parts: Array<[number, string, string]>): string {
  return parts
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
    .join(" · ");
}

/** The answer for a key, asked for once: whoever wants it while it is on the way waits for the same one. A failure is asked again. */
function once<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let found = cache.get(key);
  if (!found) {
    const asked = (found = load());
    cache.set(key, asked);
    asked.catch(() => {
      if (cache.get(key) === asked) cache.delete(key);
    });
  }
  return found;
}

export class ClassesProvider implements vscode.TreeDataProvider<ClassTreeNode> {
  private readonly changed = new vscode.EventEmitter<ClassTreeNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  // A refresh empties them, so an answer asked for before it, with the sign-in of that time, is not kept.
  private readonly coursesCache = new Map<string, Promise<CourseSummary[]>>();
  private readonly courseDetailCache = new Map<string, Promise<CourseDetail>>();
  private readonly moduleDetailCache = new Map<string, Promise<ModuleDetail>>();
  private readonly moduleCache = new Map<string, Promise<ModuleContext>>();

  constructor(private readonly sessions: SessionManager) {
    sessions.onDidChange(() => this.refresh());
  }

  refresh(): void {
    this.coursesCache.clear();
    this.courseDetailCache.clear();
    this.moduleDetailCache.clear();
    this.moduleCache.clear();
    this.changed.fire(undefined);
  }

  loadCourses(client: ClassBuilderClient): Promise<CourseSummary[]> {
    return once(this.coursesCache, "", () => client.listCourses());
  }

  loadCourseDetail(client: ClassBuilderClient, courseId: string): Promise<CourseDetail> {
    return once(this.courseDetailCache, courseId, () => client.getCourse(courseId));
  }

  loadModuleDetail(client: ClassBuilderClient, moduleId: string): Promise<ModuleDetail> {
    return once(this.moduleDetailCache, moduleId, () => client.getModule(moduleId));
  }

  loadModule(client: ClassBuilderClient, moduleId: string): Promise<ModuleContext> {
    return once(this.moduleCache, moduleId, async () => {
      const detail = await this.loadModuleDetail(client, moduleId);
      // A guest may have the module and not its class.
      const course = detail.moduleOnly
        ? undefined
        : this.loadCourseDetail(client, detail.courseId).catch((err) => {
            if (err instanceof HttpError && err.status === 401) throw err;
            return undefined;
          });
      const resources = await loadResources(client, detail, course);
      return { server: client.serverUrl, detail, course: await course, resources };
    });
  }

  private inModule(context: ModuleContext): InModule {
    const { detail } = context;
    return { context, course: { id: detail.courseId, slug: detail.courseSlug }, module: detail, moduleDetail: detail };
  }

  /** The tree node downloadAsset takes for one file of a lab or demo. */
  assetNode(context: ModuleContext, kind: "demo" | "lab", id: string, file: number): ClassTreeNode | undefined {
    const item = (kind === "lab" ? context.resources.labs : context.resources.demos).find((e) => e.id === id);
    const download = item?.downloads?.[file];
    const { course, module } = this.inModule(context);
    return item && download ? { type: "asset", course, module, itemKind: kind, item, download } : undefined;
  }

  /** The tree node downloadFiles takes for a lab or demo. */
  entryNode(context: ModuleContext, kind: "demo" | "lab", id: string): ClassTreeNode | undefined {
    const here = this.inModule(context);
    if (kind === "lab") {
      const lab = context.resources.labs.find((e) => e.id === id);
      return lab && { type: "lab", lab, ...here };
    }
    const demo = context.resources.demos.find((e) => e.id === id);
    return demo && { type: "demo", demo, ...here };
  }

  /** The tree node downloadClassAssets takes for the class of a module. */
  assetsNode({ detail, course }: ModuleContext): ClassTreeNode {
    const summary = { id: detail.courseId, slug: detail.courseSlug, title: course?.title ?? detail.courseTitle ?? detail.courseSlug };
    return { type: "course", course: summary as CourseSummary };
  }

  private sections(context: ModuleContext): ClassTreeNode[] {
    const here = this.inModule(context);
    // The module's row is the entry of its teaching.
    const sections = shownSections(context.resources)
      .filter((section) => section.key !== "teachings")
      .map((section): ClassTreeNode => ({ type: "section", section, ...here }));
    return context.detail.assetsUrl ? [...sections, { type: "assets", ...here }] : sections;
  }

  private sectionEntries(node: Extract<ResourceNode, { type: "section" }>): ClassTreeNode[] {
    const { context, course, module, moduleDetail } = node;
    const here = { context, course, module, moduleDetail };
    const { resources } = context;
    return node.section.key === "demos"
      ? resources.demos.map((demo) => ({ type: "demo", demo, ...here }))
      : resources.labs.map((lab) => ({ type: "lab", lab, ...here }));
  }

  private async loadClasses(client: ClassBuilderClient): Promise<ClassTreeNode[]> {
    return (await this.loadCourses(client)).map((course) => ({ type: "course", course }));
  }

  /** Everything a guest holds, in the order of My Learnings in the web app. A list that fails leaves the others standing. */
  private async loadLearnings(client: ClassBuilderClient): Promise<ClassTreeNode[]> {
    const lists: Record<string, Promise<ClassTreeNode[]>> = {
      classes: this.loadClasses(client),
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
      if (!node) return await (client.currentSession.isGuest ? this.loadLearnings(client) : this.loadClasses(client));
      if (node.type === "course") {
        const detail = await this.loadCourseDetail(client, node.course.id);
        return detail.modules.map((module) => ({ type: "module", course: node.course, module }));
      }
      if (node.type === "module" || node.type === "bought") return this.sections(await this.loadModule(client, node.module.id));
      return node.type === "section" ? this.sectionEntries(node) : [];
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        await sessionExpired(this.sessions);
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
      const item = moduleItem(`${m.sequence}. ${m.title}`, m.title, openTeaching(node.course.id, m.id));
      item.description = countSummary([
        [m.demoCount || m.demos.length, "demo", "demos"],
        [m.labCount || m.labs.length, "lab", "labs"],
      ]);
      return item;
    }
    if (node.type === "bought") {
      const item = moduleItem(node.module.title, node.module.title, openTeaching(node.module.courseId, node.module.id));
      item.description = node.module.courseTitle;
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
    if (node.type === "demo") return entryItem("demo", node.demo, node.moduleDetail);
    if (node.type === "lab") return entryItem("lab", node.lab, node.moduleDetail);
    if (node.type === "section") {
      const { title, codicon, color } = node.section;
      const item = new vscode.TreeItem(title, vscode.TreeItemCollapsibleState.Collapsed);
      item.iconPath = new vscode.ThemeIcon(codicon, new vscode.ThemeColor(color));
      item.contextValue = "section";
      return item;
    }
    if (node.type === "assets") {
      const item = new vscode.TreeItem(ASSETS_LABEL, vscode.TreeItemCollapsibleState.None);
      item.iconPath = new vscode.ThemeIcon("cloud-download");
      item.contextValue = node.type;
      item.command = node.moduleDetail.moduleOnly
        ? { command: "vscode.open", title: ASSETS_LABEL, arguments: [vscode.Uri.parse(resolveMediaUrl(node.context.server, node.moduleDetail.assetsUrl!))] }
        : { command: "agenticTeacher.downloadClassAssets", title: ASSETS_LABEL, arguments: [this.assetsNode(node.context)] };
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

/** A module of a class, or one bought on its own. */
function moduleItem(label: string, title: string, command: vscode.Command): vscode.TreeItem {
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed);
  item.tooltip = title;
  item.iconPath = new vscode.ThemeIcon("folder");
  item.contextValue = "module";
  item.command = command;
  return item;
}

/** A demo or lab, which opens its guide in My Learnings. */
function entryItem(kind: "demo" | "lab", entry: DemoSummary, { courseId, id }: ModuleDetail): vscode.TreeItem {
  const label = `${entry.sequence}. ${entry.title}`;
  const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
  item.tooltip = label;
  item.contextValue = entry.downloads?.length ? `${kind}-files` : kind;
  item.command = openCommand({ courseId, moduleId: id, choice: { kind, id: entry.id } });
  return item;
}

const openCommand = (to: LearningTarget): vscode.Command => ({ command: "agenticTeacher.openInLearnings", title: "Open in My Learnings", arguments: [to] });

const openTeaching = (courseId: string, moduleId: string) => openCommand({ courseId, moduleId, choice: { kind: "teaching" } });
