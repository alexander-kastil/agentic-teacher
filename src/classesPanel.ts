// The editor tab My Learnings: the classes of the signed-in user, the page of one class, and a module with its resources.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { SessionManager } from "./authFlow";
import { ClassBuilderClient, GuideDetail, HttpError, resolveMediaUrl } from "./classClient";
import { PageState, classImage, renderClassesPage } from "./classesPage";
import { ClassesProvider, LearningTarget, ModuleContext, sessionExpired } from "./classesTree";
import { ClassView, Shown, entryId, guideFailed, guideView } from "./classViews";
import { appPage } from "./invitationLink";
import { Choice, chosenSection, classMediaRoot, collapsedFromSaved, downloadLabels } from "./resources";
import { sanitizeHtml } from "./sanitize";
import { markMermaid, withoutFrontMatter } from "./textBlocks";

const MERMAID = ["node_modules", "mermaid", "dist", "mermaid.min.js"];

type View =
  | { level: "list" }
  | { level: "class"; courseId: string }
  | { level: "setup"; courseId: string; number: number }
  | { level: "module"; courseId?: string; moduleId: string; choice?: Choice };

/** What the page sends. */
export type PageMessage =
  | { type: "signIn" | "signOut" | "back" | "home" | "downloadAll" }
  | { type: "class"; id: string }
  | { type: "setup"; number: number }
  | { type: "module"; id: string }
  | { type: "choose"; choice: Choice }
  /** Without a file: starter and solution together. */
  | { type: "download"; kind: "demo" | "lab"; id: string; file?: number }
  | { type: "rail"; collapsed: boolean };

export interface LearningsPage {
  receive(message: PageMessage): Promise<void>;
}

const COLLAPSED_KEY = "agenticTeacher.resourcesCollapsed";

export function registerClassesPage(context: vscode.ExtensionContext, sessions: SessionManager, provider: ClassesProvider): LearningsPage {
  const mark = fs.readFileSync(path.join(context.extensionPath, "media", "teacher-mark.svg"), "utf8").trim();
  let panel: vscode.WebviewPanel | undefined;
  let view: View = { level: "list" };
  /** Whose sign-in the view belongs to; another one starts at the list. */
  let owner: string | undefined;
  let latest = 0;
  let choosing = 0;
  /** The module on screen, once it has loaded. */
  let open: (ModuleContext & { client: ClassBuilderClient }) | undefined;

  const render = (state: PageState) => {
    if (!panel) return;
    const mermaid = panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, ...MERMAID)).toString();
    panel.webview.html = renderClassesPage(state, crypto.randomBytes(16).toString("hex"), mark, mermaid);
  };

  const markdown = async (client: ClassBuilderClient, text: string | undefined, base?: string, root?: string): Promise<string> =>
    text?.trim()
      ? markMermaid(sanitizeHtml(await vscode.commands.executeCommand<string>("markdown.api.render", withoutFrontMatter(text)), { server: client.serverUrl, base: base ?? root, root }))
      : "";

  const guideOf = (client: ClassBuilderClient, { kind, id }: Extract<Choice, { id: string }>) => (kind === "lab" ? client.getLab(id) : client.getDemo(id));

  async function classViewOf(client: ClassBuilderClient, courseId: string): Promise<ClassView> {
    const course = await provider.loadCourseDetail(client, courseId);
    const root = classMediaRoot(client.serverUrl, course.mediaRoot, course.slug);
    const inline = async (items: string[] | undefined) =>
      Promise.all((items ?? []).map(async (item) => (await markdown(client, item, undefined, root)).trim().replace(/^<p>|<\/p>$/g, "")));
    const money = (text: string) => /\d[\d.,]*\s*(?:EUR|€)/i.exec(text)?.[0] ?? null;
    const facts: ClassView["facts"] = [];
    const days = course.durationDays;
    const rate = course.dailyRate?.trim();
    const material = course.material?.trim();
    if (days) facts.push({ value: days, label: days === 1 ? "Day" : "Days" });
    if (course.free) facts.push({ value: "Free", label: "" });
    if (rate) facts.push({ value: money(rate), label: "Daily rate", tooltip: rate });
    if (material) facts.push({ value: money(material), label: "Material", tooltip: material });
    if (course.maxParticipants) facts.push({ value: course.maxParticipants, label: "Max. participants" });
    const [descriptionHtml, audienceHtml, prerequisitesHtml] = await Promise.all([
      markdown(client, course.description, undefined, root),
      inline(course.audience),
      inline(course.prerequisites),
    ]);
    return {
      title: course.title,
      language: course.language,
      tags: course.tags ?? [],
      level: course.level,
      descriptionHtml,
      image: classImage(client.serverUrl, course.imageUrl),
      audienceHtml,
      prerequisitesHtml,
      setup: (course.setupRequirements ?? []).map((s) => ({ number: s.number, title: s.title, guide: !!s.guidePath })),
      facts,
      modules: course.modules,
      quiz: course.finalQuiz
        ? { questionCount: course.finalQuiz.questionCount, url: appPage(client.serverUrl, `/quizzes/${course.finalQuiz.id}?class=${courseId}`) }
        : undefined,
    };
  }

  /** What stands beside the pane for a choice; `asked` is its guide where that is on the way already. */
  async function shownFor(module: NonNullable<typeof open>, choice: Choice, asked?: Promise<GuideDetail>): Promise<Shown> {
    const { client, resources } = module;
    const { media } = resources;
    const opened = { current: entryId(choice) };
    if (choice.kind === "teaching") return { ...opened, contentHtml: await markdown(client, resources.teaching, media.teaching, media.root) };
    const { kind, id } = choice;
    const list = kind === "lab" ? resources.labs : resources.demos;
    const at = list.findIndex((e) => e.id === id);
    try {
      const guide = await (asked ?? guideOf(client, choice));
      const beside = (i: number) => (at < 0 ? undefined : list[i]?.id);
      const text = await markdown(client, guide.markdownContent, (kind === "lab" ? media.labs : media.demos)[id], media.root);
      return { ...opened, contentHtml: guideView(kind, guide.sequence, text, beside(at - 1), beside(at + 1)) };
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) throw err;
      return { ...opened, contentHtml: guideFailed(kind) };
    }
  }

  /** A newer load, or a closed tab, makes an older one drop its answer. */
  const load = async (): Promise<void> => {
    if (!panel) return;
    const mine = ++latest;
    choosing++;
    open = undefined;
    // Read first: the loading page already names the user, and never the one before a switch of account.
    const session = await sessions.getSession();
    if (mine !== latest) return;
    const identity = session ? JSON.stringify([session.serverUrl, session.authMode, session.userName]) : "";
    if (owner !== undefined && owner !== identity) view = { level: "list" };
    owner = identity;
    const account = session ? { name: session.userName } : undefined;
    const home = session?.isGuest ? "My Learnings" : "Classes";
    const at = view;
    const back = at.level === "list" ? undefined : at.level === "class" ? home : "Class";
    render({ kind: "loading", account, back });
    const client = await sessions.getClient();
    if (mine !== latest) return;
    if (!client) return render({ kind: "signedOut" });
    const server = client.serverUrl;
    try {
      if (at.level === "list") {
        const courses = await provider.loadCourses(client);
        if (mine !== latest) return;
        render({ kind: "classes", account, classes: courses.map((c) => ({ id: c.id, title: c.title, image: classImage(server, c.imageUrl) })) });
      } else if (at.level === "class") {
        const page = await classViewOf(client, at.courseId);
        if (mine !== latest) return;
        render({ kind: "class", account, server, back: home, view: page });
      } else if (at.level === "setup") {
        const [course, guide] = await Promise.all([provider.loadCourseDetail(client, at.courseId), client.getSetupGuide(at.courseId, at.number)]);
        const root = classMediaRoot(server, course.mediaRoot, course.slug);
        const labels = downloadLabels(guide.downloads ?? []);
        const page = {
          title: guide.title,
          contentHtml: await markdown(client, guide.markdownContent, root + guide.guidePath, root),
          downloads: (guide.downloads ?? []).map((d, i) => ({ label: labels[i], url: resolveMediaUrl(server, d.url) })),
        };
        if (mine !== latest) return;
        render({ kind: "setup", account, server, view: page });
      } else {
        const choice: Choice = at.choice ?? { kind: "teaching" };
        // The chosen guide is asked for beside the module; shownFor reports a failure of it.
        const guide = choice.kind === "teaching" ? undefined : guideOf(client, choice);
        guide?.catch(() => undefined);
        const module = { ...(await provider.loadModule(client, at.moduleId)), client };
        const { detail, resources } = module;
        const shown = await shownFor(module, choice, guide);
        if (mine !== latest) return;
        open = module;
        view = { level: "module", courseId: detail.courseId, moduleId: detail.id, choice };
        render({
          kind: "module",
          account,
          server,
          back: detail.moduleOnly ? "My Learnings" : "Class",
          view: {
            title: detail.title,
            sequence: detail.sequence,
            moduleId: detail.id,
            classPage: !detail.moduleOnly,
            resources,
            assets: !!detail.assetsUrl,
            collapsed: collapsedFromSaved(context.globalState.get(COLLAPSED_KEY)),
            shown,
          },
        });
      }
    } catch (err) {
      if (mine !== latest) return;
      if (err instanceof HttpError && err.status === 401) return sessionExpired(sessions);
      const message = err instanceof Error ? err.message : String(err);
      const what = at.level === "setup" ? "guide" : at.level;
      const text =
        at.level === "list"
          ? undefined
          : err instanceof HttpError && err.status === 404
            ? `${what[0].toUpperCase()}${what.slice(1)} not found.`
            : `Could not load the ${what}.`;
      render({ kind: "error", account, back, text, message });
    }
  };

  const go = (to: View) => {
    view = to;
    return load();
  };

  async function choose(choice: Choice): Promise<void> {
    const module = open;
    if (!module || view.level !== "module") return;
    const mine = ++choosing;
    view = { ...view, choice };
    try {
      const shown = await shownFor(module, choice);
      if (mine !== choosing || module !== open) return;
      await panel?.webview.postMessage({
        type: "show",
        ...shown,
        rail: chosenSection(shown.current),
      });
    } catch (err) {
      if (mine !== choosing || module !== open) return;
      if (err instanceof HttpError && err.status === 401) return sessionExpired(sessions);
      void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }

  async function receive(message: PageMessage): Promise<void> {
    switch (message.type) {
      case "rail":
        await context.globalState.update(COLLAPSED_KEY, message.collapsed);
        return;
      case "signIn":
      case "signOut":
        await vscode.commands.executeCommand(`agenticTeacher.${message.type}`);
        return;
      case "class":
        return go({ level: "class", courseId: message.id });
      case "setup":
        if (view.level === "class") return go({ level: "setup", courseId: view.courseId, number: message.number });
        return;
      case "module":
        return go({ level: "module", courseId: "courseId" in view ? view.courseId : undefined, moduleId: message.id });
      case "back": {
        const courseId = view.level === "setup" || (view.level === "module" && !open?.detail.moduleOnly) ? view.courseId : undefined;
        return go(courseId ? { level: "class", courseId } : { level: "list" });
      }
      case "home":
        return go({ level: "list" });
      case "choose":
        return choose(message.choice);
      case "download": {
        const { kind, id, file } = message;
        const node = open && (file === undefined ? provider.entryNode(open, kind, id) : provider.assetNode(open, kind, id, file));
        if (node) await vscode.commands.executeCommand(`agenticTeacher.${file === undefined ? "downloadFiles" : "downloadAsset"}`, node);
        return;
      }
      case "downloadAll":
        if (open) await vscode.commands.executeCommand("agenticTeacher.downloadClassAssets", provider.assetsNode(open));
        return;
    }
  }

  const show = (): vscode.WebviewPanel => {
    if (panel) {
      panel.reveal();
      return panel;
    }
    panel = vscode.window.createWebviewPanel("agenticTeacher.classesPage", "My Learnings", vscode.ViewColumn.Active, {
      enableScripts: true,
      // A choice changes only a part of the page, which a hidden tab has to keep.
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, ...MERMAID.slice(0, -1))],
    });
    panel.onDidDispose(() => {
      panel = undefined;
      open = undefined;
      latest++;
    });
    panel.webview.onDidReceiveMessage((message: PageMessage) => void receive(message));
    view = { level: "list" };
    owner = undefined;
    return panel;
  };

  context.subscriptions.push(
    provider.onDidChangeTreeData(() => void load()),
    vscode.commands.registerCommand("agenticTeacher.openClassesPage", () => {
      const fresh = !panel;
      const shownPanel = show();
      if (fresh) void load();
      return shownPanel;
    }),
    /** The side bar tree: an entry opens on its module page. */
    vscode.commands.registerCommand("agenticTeacher.openInLearnings", async (target: LearningTarget | { courseId: string }) => {
      const shownPanel = show();
      const same = "moduleId" in target && view.level === "module" && view.moduleId === target.moduleId && open;
      // Without a module the class page opens, as after "Connect with Code".
      if (!("moduleId" in target)) await go({ level: "class", courseId: target.courseId });
      else if (same) await choose(target.choice);
      else await go({ level: "module", ...target });
      return shownPanel;
    }),
    { dispose: () => panel?.dispose() },
  );

  return { receive };
}
