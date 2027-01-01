// The full page My Learnings: what it shows in each state, and what the messages of the page do.
import * as assert from "node:assert/strict";
import type * as http from "node:http";
import * as vscode from "vscode";
import type { TeacherApi } from "../../src/extension";
import { El, all, hasClass, message, one, parse, text, texts } from "../dom";
import { activate, forgetServerUrl, listen, replace, sendJson, signIn, signOut, until } from "./helpers";

type Check = (page: El) => boolean;
/** The page has such an element, with that text where one is given. */
const has =
  (selector: string, value?: string): Check =>
  (page) =>
    value === undefined ? all(page, selector).length > 0 : texts(page, selector).includes(value);
const signedOut = has("button#sign-in", "Sign In");
const list = has("ul.grid li.card");
const pane = has("aside#resources");
const classContent = has("h2", "Class content");

describe("the full page of classes", () => {
  const course = (n: number, title: string, imageUrl: string | null) => ({ id: `p${n}`, slug: `page-${n}`, title, imageUrl, moduleCount: 0, demoCount: 0, labCount: 0 });
  const two = [course(1, "Agents & <Tools>", "/media/k/sig/a.png"), course(2, "No Picture", null)];
  let api: TeacherApi;
  let courses = two;
  let status = 200;
  let guest = false;
  let userName: string | undefined = "Learner";
  let held: Promise<void> | undefined;
  let server: http.Server;
  let base: string;
  let restore = () => {};
  const warnings: string[] = [];

  const open = () => vscode.commands.executeCommand<vscode.WebviewPanel>("agenticTeacher.openClassesPage");
  const signInHere = () => signIn(base);
  const tabs = () =>
    vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.endsWith("agenticTeacher.classesPage"));
  /** The tab list follows the editors a moment later and says so. */
  const tabsAre = (condition: () => boolean, what: string) => until(condition, what, vscode.window.tabGroups.onDidChangeTabs);
  const closeAll = async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await tabsAre(() => tabs().length === 0, "the tab of the page is closed");
  };
  const shows = async (panel: vscode.WebviewPanel, ...checks: Check[]): Promise<El> => {
    let page: El | undefined;
    await until(
      () => {
        page = parse(panel.webview.html);
        return checks.every((check) => check(page!));
      },
      () => `${checks.join(" and ")} in ${panel.webview.html.slice(panel.webview.html.indexOf("<body>"))}`,
    );
    return page!;
  };

  before(async () => {
    api = await activate();
    const listening = await listen((req, res) => {
      const json = (body: unknown) => sendJson(res, body);
      if (req.url === "/api/auth/me") return json({ name: userName, roles: [], permissions: [], isGuest: guest });
      if (req.url === "/api/courses" && held) return void held.then(() => json(courses));
      const summary = { id: "m1", sequence: 1, slug: "01-intro", title: "Introduction <1>", slideCount: 2, labCount: 1, demoCount: 1, labs: [], demos: [] };
      const detail = {
        ...summary,
        knowledgeMarkdown: "Knowledge of the module",
        courseId: "p1",
        courseSlug: "page-1",
        assetsUrl: "k/sig/all.zip",
        labs: [{ id: "l1", sequence: 1, slug: "lab-1", title: "Lab" }],
        demos: [{ id: "d1", sequence: 1, slug: "demo-1", title: "Demo" }],
      };
      if (req.url === "/api/courses/p1")
        return json({
          id: "p1",
          slug: "page-1",
          title: courses[0]?.title,
          language: "en",
          description: "A **bold** class <script>alert(1)</script>",
          audience: ["Developers"],
          durationDays: 2,
          setupRequirements: [{ number: 1, title: "Tool", guidePath: "setup/tool.md" }],
          finalQuiz: { id: "q1", title: "Quiz", questionCount: 5 },
          modules: [summary],
        });
      if (req.url === "/api/courses/p1/setup/1") return json({ number: 1, title: "Tool", guidePath: "setup/tool.md", markdownContent: "Install the tool", downloads: [] });
      if (req.url === "/api/modules/m1") return json(detail);
      if (req.url === "/api/modules/slow") return void (held ?? Promise.resolve()).then(() => json(detail));
      if (req.url === "/api/modules/broken") return void res.writeHead(500).end();
      if (req.url === "/api/modules/expired") return void res.writeHead(401).end();
      if (req.url === "/api/labs/l1") return json({ id: "l1", moduleId: "m1", sequence: 1, slug: "lab-1", title: "Lab", markdownContent: "Do the lab" });
      if (req.url === "/api/demos/d1") return json({ id: "d1", moduleId: "m1", sequence: 1, slug: "demo-1", title: "Demo", markdownContent: "Watch the demo" });
      if (req.url === "/api/courses" && status === 200) return json(courses);
      if (req.url === "/api/courses") return void res.writeHead(status).end();
      if (req.url === "/api/modules/bought" || req.url === "/api/quizzes" || req.url === "/api/instructions") return json([]);
      res.writeHead(404).end();
    });
    server = listening.server;
    base = listening.base;
    restore = replace(vscode.window, {
      showWarningMessage: async (warning: string) => void warnings.push(warning),
      showInformationMessage: async () => undefined,
      showErrorMessage: async () => undefined,
    });
  });

  beforeEach(async () => {
    await closeAll();
    await signOut();
    courses = two;
    status = 200;
    guest = false;
    userName = "Learner";
    held = undefined;
    warnings.length = 0;
    await api.learnings.receive({ type: "rail", collapsed: false });
  });

  after(async () => {
    await closeAll();
    await signOut();
    restore();
    await forgetServerUrl();
    server.close();
  });

  it("opens from the command palette and the title bar of the Classes view, signed out too", () => {
    const pkg = vscode.extensions.getExtension("integrations-at.class-teacher")!.packageJSON;
    const command = pkg.contributes.commands.find((c: { command: string }) => c.command === "agenticTeacher.openClassesPage");
    assert.deepEqual([command.title, command.category, command.icon], ["My Learnings", "Class Teacher", "$(library)"]);
    const menu = pkg.contributes.menus["view/title"].find((m: { command: string }) => m.command === "agenticTeacher.openClassesPage");
    assert.deepEqual([menu.when, menu.group], ["view == agenticTeacher.classes", "navigation@0"]);
    assert.equal(pkg.contributes.menus.commandPalette.some((m: { command: string }) => m.command === "agenticTeacher.openClassesPage"), false);
  });

  it("shows Sign In when signed out, the classes by themselves after signing in, and Sign In again after signing out", async () => {
    const panel = await open();
    assert.equal(panel.title, "My Learnings");
    assert.equal(all(await shows(panel, signedOut), "li.card").length, 0);

    await signInHere();
    const page = await shows(panel, list);
    const cards = all(page, "li.card");
    assert.equal(cards.length, 2);
    const image = one(cards[0], "img");
    assert.deepEqual([image.attrs.src, image.attrs.alt], [`${base}/media/k/sig/a.png`, "Agents & <Tools>"]);
    assert.ok(one(page, "meta[http-equiv=Content-Security-Policy]").attrs.content.includes(`img-src ${base};`));
    assert.equal(one(cards[1], "svg[role=img]").attrs["aria-label"], "No Picture");
    assert.equal(all(cards[1], "img").length, 0);
    assert.equal(signedOut(page), false);

    await signOut();
    assert.equal(all(await shows(panel, signedOut), "li.card").length, 0);
  });

  it("opens from the status bar entry, for a guest and everyone else", async () => {
    assert.equal(api.statusBar.command, "agenticTeacher.openClassesPage");
    assert.equal(api.statusBar.tooltip, "Class Teacher: My Learnings");
    assert.match(api.statusBar.text, /^\$\(mortar-board\) Teacher: \d+ held · \d+ notes$/);
    for (const isGuest of [false, true]) {
      await closeAll();
      guest = isGuest;
      await signInHere();
      await vscode.commands.executeCommand(api.statusBar.command as string);
      await tabsAre(() => tabs().length > 0, "the status bar entry opens a tab");
      assert.deepEqual(tabs().map((t) => t.label), ["My Learnings"]);
    }
  });

  it("names the signed-in user above the classes, and never the previous one after a switch of account", async () => {
    const user = (name: string): Check => (page) => texts(page, ".account .user").join() === name && texts(page, ".account button").join() === "Sign Out";
    userName = "Ada <One>";
    await signInHere();
    const panel = await open();
    await shows(panel, list, user("Ada <One>"));

    let release = () => {};
    held = new Promise<void>((resolve) => (release = resolve));
    userName = "Grace Two";
    await signInHere();
    const loading = await shows(panel, user("Grace Two"), has("[role=status]"));
    assert.equal(text(one(loading, "body")).includes("Ada"), false);
    release();
    held = undefined;
    await shows(panel, list);

    courses = [];
    await vscode.commands.executeCommand("agenticTeacher.refreshClasses");
    await shows(panel, user("Grace Two"), has("p", "My Learnings is empty."));
    status = 500;
    await vscode.commands.executeCommand("agenticTeacher.refreshClasses");
    await shows(panel, user("Grace Two"), has("[role=alert]"));

    await signOut();
    const page = await shows(panel, signedOut);
    assert.deepEqual(texts(page, "button"), ["Sign In"]);
    assert.equal(all(page, ".account").length, 0);
  });

  it("shows Sign Out alone when the server names no user", async () => {
    userName = undefined;
    await signInHere();
    const page = await shows(await open(), has(".account button", "Sign Out"));
    assert.equal(all(page, ".account .user").length, 0);
  });

  it("shows a guest the classes the same way", async () => {
    guest = true;
    await signInHere();
    await shows(await open(), has("li.card h2", "No Picture"));
  });

  it("keeps one tab, and opening it again brings that tab to the front", async () => {
    await signInHere();
    const panel = await open();
    await shows(panel, list);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: "in front" }));
    await tabsAre(() => tabs().length === 1 && !tabs()[0].isActive, "another editor is in front of the page");

    assert.equal(await open(), panel);
    await tabsAre(() => tabs()[0]?.isActive === true, "the page is in front again");
    assert.equal(tabs().length, 1);

    panel.dispose();
    const next = await open();
    assert.notEqual(next, panel);
    await shows(next, list);
  });

  it("loads again on Refresh and says when there is nothing or the request fails", async () => {
    await signInHere();
    const panel = await open();
    await shows(panel, has("li.card h2", "No Picture"));

    courses = [course(3, "Brand New", null)];
    await vscode.commands.executeCommand("agenticTeacher.refreshClasses");
    await shows(panel, has("li.card h2", "Brand New"));

    courses = [];
    await vscode.commands.executeCommand("agenticTeacher.refreshClasses");
    await shows(panel, has("p", "My Learnings is empty."));

    status = 500;
    await vscode.commands.executeCommand("agenticTeacher.refreshClasses");
    await shows(panel, (page) => texts(page, "[role=alert]").join().startsWith("Could not load My Learnings: 500"));
  });

  it("shows Sign In again when the session has expired", async () => {
    await signInHere();
    status = 401;
    const panel = await open();
    await shows(panel, signedOut);
    assert.deepEqual([...new Set(warnings)], ["Session expired. Sign in again."]);
    assert.equal(await api.sessions.getSession(), null);
  });

  const send = (sent: Parameters<typeof api.learnings.receive>[0]) => api.learnings.receive(sent);
  const posted: Array<{ type: string; current: string; contentHtml: string; rail?: string }> = [];
  const record = (panel: vscode.WebviewPanel) => {
    posted.length = 0;
    Object.assign(panel.webview, { postMessage: async (sent: (typeof posted)[number]) => (posted.push(sent), true) });
  };
  const openClass = async () => {
    await signInHere();
    const panel = await open();
    await shows(panel, list);
    await send({ type: "class", id: "p1" });
    return panel;
  };

  it("opens the class of a card with its header and module cards, and goes back to the list", async () => {
    const panel = await openClass();
    const page = await shows(panel, classContent);
    assert.equal(one(page, "button.back").attrs["aria-label"], "Back to classes");
    assert.deepEqual(texts(page, "h1"), ["Agents & <Tools>"]);
    assert.equal(all(page, "svg[aria-label=English]").length, 1);
    assert.deepEqual(texts(page, "strong"), ["bold"]);
    assert.ok(texts(page, "summary h2").includes("Audience"));
    assert.ok(texts(page, "span").includes("2 Days"));
    assert.deepEqual(texts(page, "li h3"), ["Introduction <1>", "Quiz"]);
    assert.deepEqual(texts(page, ".account .user"), ["Learner"]);
    assert.equal(all(page, "script").some((script) => text(script).includes("alert(1)")), false);

    await send({ type: "setup", number: 1 });
    await shows(panel, has("p", "Install the tool"));
    await send({ type: "back" });
    await shows(panel, classContent);
    await send({ type: "back" });
    await shows(panel, list);
  });

  it("shows a module with its teaching first and the chosen entry after", async () => {
    const panel = await openClass();
    await send({ type: "module", id: "m1" });
    const page = await shows(panel, pane);
    assert.match(text(one(page, "#content")), /Knowledge of the module/);
    assert.equal(one(page, "button[data-id=teaching]").attrs["aria-current"], "true");
    assert.deepEqual(texts(page, "aside h2"), ["Resources", "Teachings", "Demos", "Labs"]);
    const title = one(page, "button.class-title");
    assert.deepEqual([text(title), message(title)], ["Agents & <Tools>", { type: "back" }]);
    assert.ok(texts(page, "button").includes("Download all class assets"));
    const words = text(one(page, "aside")) + text(one(page, "#content"));
    for (const gone of ["Outline", "Transcript", "Slides", "Instructions", "Fork labs", "General deployment"]) assert.equal(words.includes(gone), false, gone);

    record(panel);
    await send({ type: "choose", choice: { kind: "lab", id: "l1" } });
    assert.equal(posted.at(-1)!.current, "lab:l1");
    assert.equal(posted.at(-1)!.rail, "labs");
    assert.match(posted.at(-1)!.contentHtml, /Do the lab/);
    await send({ type: "choose", choice: { kind: "teaching" } });
    assert.equal(posted.at(-1)!.rail, "teachings");
    assert.match(posted.at(-1)!.contentHtml, /Knowledge of the module/);

    await send({ type: "back" });
    await shows(panel, classContent);
    await send({ type: "module", id: "m1" });
    await shows(panel, pane);
    await send({ type: "home" });
    await shows(panel, list);
  });

  it("remembers the collapsed pane from module to module", async () => {
    const collapsed =
      (wanted: boolean): Check =>
      (page) =>
        pane(page) && hasClass(one(page, "aside#resources"), "collapsed") === wanted;
    const panel = await openClass();
    await send({ type: "module", id: "m1" });
    await shows(panel, collapsed(false));
    await send({ type: "rail", collapsed: true });
    await send({ type: "back" });
    await send({ type: "module", id: "m1" });
    await shows(panel, collapsed(true));
    await send({ type: "rail", collapsed: false });
    await send({ type: "module", id: "m1" });
    await shows(panel, collapsed(false));
  });

  it("opens an entry of the side bar on its module page", async () => {
    await signInHere();
    const panel = await vscode.commands.executeCommand<vscode.WebviewPanel>("agenticTeacher.openInLearnings", {
      courseId: "p1",
      moduleId: "m1",
      choice: { kind: "demo", id: "d1" },
    });
    const page = await shows(panel, has("#content p", "Watch the demo"));
    assert.equal(one(page, "button[data-id=demo:d1]").attrs["aria-current"], "true");
    await tabsAre(() => tabs().length > 0, "the page has a tab");
    assert.equal(tabs().length, 1);
  });

  it("says so when a class or module cannot be loaded, signs out on 401 and drops a late answer", async () => {
    const panel = await openClass();
    await send({ type: "module", id: "missing" });
    await shows(panel, has("[role=alert]", "Module not found."));
    status = 500;
    await send({ type: "module", id: "broken" });
    await shows(panel, has("[role=alert]", "Could not load the module."));

    let release = () => {};
    held = new Promise<void>((resolve) => (release = resolve));
    const late = send({ type: "module", id: "slow" });
    await send({ type: "back" });
    release();
    await late;
    held = undefined;
    assert.equal(pane(parse(panel.webview.html)), false);

    status = 401;
    await send({ type: "module", id: "expired" });
    await shows(panel, signedOut);
    assert.deepEqual([...new Set(warnings)], ["Session expired. Sign in again."]);
  });

  it("goes to Sign In when signed out on a module page, and to the list after signing in again", async () => {
    const panel = await openClass();
    await send({ type: "module", id: "m1" });
    await shows(panel, pane);
    await send({ type: "signOut" });
    assert.equal(pane(await shows(panel, signedOut)), false);
    await signInHere();
    await shows(panel, list);
  });
});
