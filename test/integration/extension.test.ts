import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import * as vscode from "vscode";
import type { TeacherApi } from "../../src/extension";
import type { DownloadResult } from "../../src/classDownloader";

function buildZip(entries: Array<{ name: string; data: string }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.data, "utf8");
    const comp = zlib.deflateRawSync(raw);
    const crc = zlib.crc32(raw) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, comp);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe("Class Teacher extension", () => {
  let api: TeacherApi;
  const root = () => vscode.workspace.workspaceFolders![0].uri.fsPath;
  const feedbackFile = () => path.join(root(), ".work", "agentic-teacher", "log", "feedback.jsonl");

  before(async () => {
    const ext = vscode.extensions.getExtension<TeacherApi>("integrations-at.class-teacher");
    assert.ok(ext, "extension is installed in the test host");
    api = await ext.activate();
    assert.equal(ext.isActive, true);
  });

  it("registers its commands", async () => {
    const all = await vscode.commands.getCommands(true);
    for (const id of [
      "agenticTeacher.agree",
      "agenticTeacher.disagree",
      "agenticTeacher.showCorrection",
      "agenticTeacher.openWelcome",
      "agenticTeacher.corrections.focus",
      "agenticTeacher.progress.focus",
      "agenticTeacher.classes.focus",
      "agenticTeacher.signIn",
      "agenticTeacher.addInvitation",
      "agenticTeacher.signOut",
      "agenticTeacher.refreshClasses",
      "agenticTeacher.downloadClass",
      "agenticTeacher.downloadClassAssets",
      "agenticTeacher.downloadModule",
      "agenticTeacher.downloadDemo",
      "agenticTeacher.downloadLab",
      "agenticTeacher.downloadAsset",
    ]) {
      assert.ok(all.includes(id), `${id} registered`);
    }
  });

  it("contributes the walkthrough, its step files, the icon and the Corrections welcome view", () => {
    const ext = vscode.extensions.getExtension("integrations-at.class-teacher")!;
    const pkg = ext.packageJSON;
    const walk = pkg.contributes.walkthroughs[0];
    assert.equal(walk.id, "getStarted");
    assert.equal(walk.title, "Get started with Class Teacher");
    assert.equal(walk.steps.length, 6);
    for (const step of walk.steps) assert.ok(fs.existsSync(path.join(ext.extensionPath, step.media.markdown)), step.media.markdown);
    assert.ok(fs.existsSync(path.join(ext.extensionPath, pkg.icon)), "extension icon exists");
    const welcome = pkg.contributes.viewsWelcome.find((w: { view: string }) => w.view === "agenticTeacher.corrections");
    assert.match(welcome.contents, /command:agenticTeacher\.openWelcome/);
    assert.equal(welcome.when, "!agenticTeacher.hasLog");
  });

  it("Open Welcome runs without error", async () => {
    await vscode.commands.executeCommand("agenticTeacher.openWelcome");
  });

  it("Corrections tree returns the fixture sessions and entries", () => {
    const sessions = api.corrections.getChildren();
    assert.deepEqual(
      sessions.map((n) => api.corrections.getTreeItem(n).label),
      ["sess-new", "sess-old"],
    );
    const entries = api.corrections.getChildren(sessions[0]);
    const items = entries.map((n) => api.corrections.getTreeItem(n));
    assert.deepEqual(items.map((i) => i.label), ["No any types", "Small functions", "Tests assert behavior", "Small functions"]);
    assert.equal(items[0].description, "clean-code · src/util.ts · +1 more");
    assert.equal(items[0].command?.command, "vscode.open");
    assert.equal(items[0].collapsibleState, vscode.TreeItemCollapsibleState.Collapsed, "a hold with two violations has children");
    assert.equal((items[0].iconPath as vscode.ThemeIcon).id, "debug-pause");
    assert.equal((items[1].iconPath as vscode.ThemeIcon).id, "comment", "a gate note appears as a note");
    assert.equal(items[1].collapsibleState, vscode.TreeItemCollapsibleState.None);
    assert.equal(items[2].command, undefined, "review notes without a path have no open command");
    assert.equal(api.corrections.getTreeItem(sessions[0]).description?.toString().startsWith("1 held · 3 notes · 2 passed"), true);
    assert.equal(api.corrections.getChildren(sessions[1]).length, 1);
    assert.equal(api.statusBar.text, "$(mortar-board) Teacher: 2 held · 3 notes");
  });

  it("a hold lists every violation with its Source, mode and precheck", () => {
    const hold = api.corrections.getChildren(api.corrections.getChildren()[0])[0];
    const tip = String(api.corrections.getTreeItem(hold).tooltip);
    assert.match(tip, /No any types/);
    assert.match(tip, /Descriptive names/);
    assert.match(tip, /Source: TypeScript handbook, Everyday Types/);
    assert.match(tip, /Source: Clean Code, chapter 2/);
    assert.match(tip, /Mode: socratic/);
    assert.match(tip, /Precheck: suspicious/);
    const children = api.corrections.getChildren(hold).map((n) => api.corrections.getTreeItem(n));
    assert.deepEqual(children.map((c) => c.label), ["No any types", "Descriptive names"]);
    assert.deepEqual(children.map((c) => c.description), ["Source: TypeScript handbook, Everyday Types", "Source: Clean Code, chapter 2"]);
  });

  it("a v1 hold still shows its rule and note", () => {
    const old = api.corrections.getChildren(api.corrections.getChildren()[1])[0];
    const item = api.corrections.getTreeItem(old);
    assert.equal(item.label, "No any types");
    assert.match(String(item.tooltip), /Give it an explicit type/);
    assert.equal(api.corrections.getChildren(old).length, 0);
  });

  it("Profiles tree lists profiles and their rules", () => {
    const profiles = api.profiles.getChildren();
    assert.deepEqual(profiles.map((n) => api.profiles.getTreeItem(n).label), ["clean-code", "testing"]);
    const rules = api.profiles.getChildren(profiles[0]).map((n) => api.profiles.getTreeItem(n));
    assert.deepEqual(rules.map((r) => r.label), ["No any types", "Small functions", "Descriptive names"]);
    const opts = rules[1].command?.arguments?.[1] as { selection: vscode.Range };
    assert.equal(opts.selection.start.line, 13);
  });

  it("Progress tree lists profiles and rules from progress.json", () => {
    const profiles = api.progress.getChildren();
    const profileItems = profiles.map((n) => api.progress.getTreeItem(n));
    assert.deepEqual(profileItems.map((i) => i.label), ["clean-code", "testing"]);
    assert.equal(profileItems[0].description, "1 of 2 mastered");
    const rules = api.progress.getChildren(profiles[0]).map((n) => api.progress.getTreeItem(n));
    assert.deepEqual(rules.map((r) => r.label), ["No any types", "Small functions"]);
    assert.equal(rules[0].description, "3 holds · 0 passes since hold");
    assert.equal(rules[1].description, "1 holds · 3 passes since hold");
    assert.equal((rules[1].iconPath as vscode.ThemeIcon).id, "check");
    assert.notEqual((rules[0].iconPath as vscode.ThemeIcon).id, "check");
  });

  it("Agree appends a feedback line and the tree shows the verdict", async () => {
    assert.equal(fs.existsSync(feedbackFile()), false, "fresh workspace copy has no feedback yet");
    const entry = api.corrections.getChildren(api.corrections.getChildren()[0])[0];
    await vscode.commands.executeCommand("agenticTeacher.agree", entry);
    const lines = fs.readFileSync(feedbackFile(), "utf8").trimEnd().split("\n");
    assert.equal(lines.length, 1);
    const fb = JSON.parse(lines[0]);
    assert.equal(fb.verdict, "agree");
    assert.equal(fb.session, "sess-new");
    assert.equal(fb.kind, "gate");
    assert.equal(fb.index, 0);
    assert.equal(fb.entryAt, 1759826580000);
    assert.equal(fb.rule, "No any types");
    assert.equal(fb.path, "src/util.ts");
    assert.equal(typeof fb.at, "number");
    const fresh = api.corrections.getChildren(api.corrections.getChildren()[0])[0];
    assert.match(String(api.corrections.getTreeItem(fresh).description), /agreed$/);
  });

  it("Disagree with a comment appends a second line", async () => {
    const note = api.corrections.getChildren(api.corrections.getChildren()[0])[3];
    await vscode.commands.executeCommand("agenticTeacher.disagree", note, "render is a lookup table");
    const lines = fs.readFileSync(feedbackFile(), "utf8").trimEnd().split("\n");
    assert.equal(lines.length, 2);
    const fb = JSON.parse(lines[1]);
    assert.deepEqual([fb.verdict, fb.kind, fb.index, fb.comment], ["disagree", "review", 1, "render is a lookup table"]);
  });

  it("Show Correction opens a webview with the held action", async () => {
    const entry = api.corrections.getChildren(api.corrections.getChildren()[0])[0];
    const panel = (await vscode.commands.executeCommand("agenticTeacher.showCorrection", entry)) as vscode.WebviewPanel;
    assert.ok(panel);
    assert.match(panel.webview.html, /Held action/);
    assert.match(panel.webview.html, /export function load\(\): any/);
    assert.match(panel.webview.html, /Violations/);
    assert.match(panel.webview.html, /Descriptive names/);
    assert.match(panel.webview.html, /Clean Code, chapter 2/);
    assert.match(panel.webview.html, /socratic/);
    assert.match(panel.webview.html, /suspicious/);
    panel.dispose();
  });

  it("picks up a new session file written by the mod", async () => {
    const file = path.join(root(), ".work", "agentic-teacher", "log", "sess-live.jsonl");
    const line = { at: Date.now(), kind: "gate", profile: "clean-code", path: "src/app.ts", verdict: "hold", rule: "No any types", note: "live", sentChars: 1 };
    fs.writeFileSync(file, JSON.stringify(line) + "\n");
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && api.corrections.sessions[0]?.id !== "sess-live") await new Promise((r) => setTimeout(r, 200));
    assert.equal(api.corrections.sessions[0]?.id, "sess-live", "watcher refreshed the tree");
    assert.equal(api.statusBar.text, "$(mortar-board) Teacher: 3 held · 3 notes");
  });

  it("picks up a progress.json rewrite by the mod", async () => {
    const file = path.join(root(), ".work", "agentic-teacher", "log", "progress.json");
    const next = {
      updatedAt: Date.now(),
      masterAfter: 3,
      profiles: { "clean-code": { "No any types": { holds: 3, passesSinceHold: 3, mastered: true } } },
    };
    fs.writeFileSync(file, JSON.stringify(next));
    const deadline = Date.now() + 15000;
    const mastered = () => api.progress.progress?.profiles["clean-code"]?.["No any types"]?.mastered === true;
    while (Date.now() < deadline && !mastered()) await new Promise((r) => setTimeout(r, 200));
    assert.equal(mastered(), true, "watcher refreshed the Progress view");
    assert.deepEqual(api.progress.getChildren().map((n) => api.progress.getTreeItem(n).label), ["clean-code"]);
  });

  it("Classes view browses courses, modules, demos, labs and assets and downloads them to disk", async () => {
    const starterZip = buildZip([{ name: "starter/index.ts", data: "export const a = 1;\n" }]);
    const exportZip = buildZip([
      { name: "class-builder-course.json", data: JSON.stringify({ slug: "demo-class", title: "Demo Class" }) },
      { name: "01-intro/labs/lab-1/README.md", data: "# Exported Lab\n" },
    ]);
    const assetsZip = buildZip([{ name: "01-intro/demos/demo-1/run.sh", data: "echo hi\n" }]);
    let starterMissing = false;

    const server = http.createServer((req, res) => {
      if (req.url === "/api/auth/me") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ name: "Test User", roles: ["Administrator"], permissions: ["*"], isGuest: false }));
        return;
      }
      if (req.url === "/api/courses") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify([{ id: "c1", slug: "demo-class", title: "Demo Class", description: "", language: "en", moduleCount: 1, slideCount: 1, labCount: 1, demoCount: 1 }]),
        );
        return;
      }
      if (req.url === "/api/courses/c1") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            id: "c1",
            slug: "demo-class",
            title: "Demo Class",
            description: "",
            language: "en",
            modules: [
              {
                id: "m1",
                sequence: 1,
                slug: "01-intro",
                title: "Introduction",
                slideCount: 1,
                labCount: 1,
                demoCount: 1,
                labs: [{ id: "l1", sequence: 1, slug: "lab-1", title: "First Lab" }],
                demos: [{ id: "d1", sequence: 1, slug: "demo-1", title: "First Demo" }],
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/api/modules/m1") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            id: "m1",
            sequence: 1,
            slug: "01-intro",
            title: "Introduction",
            knowledgeMarkdown: "# Intro\n",
            courseId: "c1",
            courseSlug: "demo-class",
            assetsUrl: "k/sig/classes/demo-class/class-builder/assets/demo-class-assets.zip",
            labs: [{ id: "l1", sequence: 1, slug: "lab-1", title: "First Lab", downloads: [{ kind: "starter", name: "starter", url: "k/sig/classes/demo-class/class-builder/downloads/starter.zip" }] }],
            demos: [{ id: "d1", sequence: 1, slug: "demo-1", title: "First Demo", downloads: [{ kind: "file", name: "run.sh", url: "k/sig/classes/demo-class/class-builder/downloads/run.sh" }] }],
          }),
        );
        return;
      }
      if (req.url === "/api/labs/l1") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({ id: "l1", moduleId: "m1", sequence: 1, slug: "lab-1", title: "First Lab", markdownContent: "# First Lab Guide\n" }),
        );
        return;
      }
      if (req.url === "/api/demos/d1") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({ id: "d1", moduleId: "m1", sequence: 1, slug: "demo-1", title: "First Demo", markdownContent: "# First Demo Guide\n" }),
        );
        return;
      }
      if (req.url === "/api/courses/c1/export") {
        res.writeHead(200, { "Content-Type": "application/zip" }).end(exportZip);
        return;
      }
      if (req.url === "/media/k/sig/classes/demo-class/class-builder/downloads/starter.zip" && !starterMissing) {
        res.writeHead(200, { "Content-Type": "application/zip" }).end(starterZip);
        return;
      }
      if (req.url === "/media/k/sig/classes/demo-class/class-builder/downloads/run.sh") {
        res.writeHead(200, { "Content-Type": "text/plain" }).end("echo hi\n");
        return;
      }
      if (req.url === "/media/k/sig/classes/demo-class/class-builder/assets/demo-class-assets.zip") {
        res.writeHead(200, { "Content-Type": "application/zip" }).end(assetsZip);
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), "agentic-teacher-ext-dl-"));
    const { showWarningMessage, showInformationMessage } = vscode.window;
    const dialogs = { showWarningMessage, showInformationMessage };
    const questions: string[] = [];
    let answer: string | undefined;
    Object.assign(vscode.window, {
      showWarningMessage: async (message: string) => {
        questions.push(message);
        return answer;
      },
      showInformationMessage: async () => undefined,
    });
    try {
      await vscode.commands.executeCommand("agenticTeacher.signIn", base);
      const courses = await api.classes.getChildren();
      assert.equal(courses.length, 1);
      assert.equal(api.classes.getTreeItem(courses[0]).label, "Demo Class");

      const modules = await api.classes.getChildren(courses[0]);
      assert.equal(modules.length, 1);
      assert.equal(api.classes.getTreeItem(modules[0]).label, "1. Introduction");

      const items = await api.classes.getChildren(modules[0]);
      assert.deepEqual(
        items.map((n) => api.classes.getTreeItem(n).label),
        ["First Demo", "First Lab"],
      );

      const labAssets = await api.classes.getChildren(items[1]);
      assert.equal(labAssets.length, 1);
      assert.equal(api.classes.getTreeItem(labAssets[0]).label, "starter");

      const classRes = (await vscode.commands.executeCommand("agenticTeacher.downloadClass", courses[0], path.join(dest, "cls"))) as DownloadResult;
      assert.equal(fs.readFileSync(path.join(classRes.rootDir, "01-intro", "labs", "lab-1", "README.md"), "utf8"), "# Exported Lab\n");

      const labRes = (await vscode.commands.executeCommand("agenticTeacher.downloadLab", items[1], path.join(dest, "lab"))) as DownloadResult;
      assert.equal(fs.readFileSync(path.join(labRes.rootDir, "README.md"), "utf8"), "# First Lab Guide\n");
      assert.equal(fs.readFileSync(path.join(labRes.rootDir, "starter", "index.ts"), "utf8"), "export const a = 1;\n");

      const demoRes = (await vscode.commands.executeCommand("agenticTeacher.downloadDemo", items[0], path.join(dest, "demo"))) as DownloadResult;
      assert.equal(fs.readFileSync(path.join(demoRes.rootDir, "README.md"), "utf8"), "# First Demo Guide\n");
      assert.equal(fs.readFileSync(path.join(demoRes.rootDir, "run.sh"), "utf8"), "echo hi\n");

      const assetRes = (await vscode.commands.executeCommand("agenticTeacher.downloadAsset", labAssets[0], path.join(dest, "asset"))) as DownloadResult;
      assert.equal(fs.readFileSync(path.join(assetRes.rootDir, "starter", "index.ts"), "utf8"), "export const a = 1;\n");

      const allAssetsRes = (await vscode.commands.executeCommand("agenticTeacher.downloadClassAssets", courses[0], path.join(dest, "all-assets"))) as DownloadResult;
      assert.equal(fs.readFileSync(path.join(allAssetsRes.rootDir, "01-intro", "demos", "demo-1", "run.sh"), "utf8"), "echo hi\n");

      // A second download never replaces the learner's own work without asking.
      const starter = path.join("demo-class", "01-intro", "labs", "lab-1", "starter", "index.ts");
      const guide = path.join("demo-class", "01-intro", "labs", "lab-1", "README.md");
      const readRoot = (rel: string) => fs.readFileSync(path.join(root(), rel), "utf8");
      const ways: Array<[string, unknown, string, string]> = [
        ["downloadClass", courses[0], guide, "# Exported Lab\n"],
        ["downloadClassAssets", courses[0], path.join("demo-class", "01-intro", "demos", "demo-1", "run.sh"), "echo hi\n"],
        ["downloadModule", modules[0], starter, "export const a = 1;\n"],
        ["downloadDemo", items[0], path.join("demo-class", "01-intro", "demos", "demo-1", "run.sh"), "echo hi\n"],
        ["downloadLab", items[1], starter, "export const a = 1;\n"],
        ["downloadAsset", labAssets[0], starter, "export const a = 1;\n"],
      ];
      for (const [command, node, rel, original] of ways) {
        fs.rmSync(path.join(root(), "demo-class"), { recursive: true, force: true });
        const run = () => vscode.commands.executeCommand<DownloadResult | undefined>(`agenticTeacher.${command}`, node);
        questions.length = 0;
        await run();
        assert.equal(readRoot(rel), original, command);
        await run();
        assert.deepEqual(questions, [], `${command}: nothing to ask about untouched files`);

        fs.writeFileSync(path.join(root(), rel), "my work\n");
        answer = undefined;
        assert.equal(await run(), undefined, `${command}: cancel`);
        assert.equal(readRoot(rel), "my work\n", `${command}: cancel`);
        answer = "Keep My Files";
        const kept = await run();
        assert.equal(kept?.kept, 1, `${command}: keep`);
        assert.equal(readRoot(rel), "my work\n", `${command}: keep`);
        answer = "Replace";
        await run();
        assert.equal(readRoot(rel), original, `${command}: replace`);
        assert.deepEqual(questions, Array(3).fill(`1 file in ${path.basename(root())} differs from the download.`), command);
      }

      // Without a question (a caller names the folder) the learner's file stays.
      fs.writeFileSync(path.join(labRes.rootDir, "starter", "index.ts"), "my work\n");
      await vscode.commands.executeCommand("agenticTeacher.downloadLab", items[1], path.join(dest, "lab"));
      assert.equal(fs.readFileSync(path.join(labRes.rootDir, "starter", "index.ts"), "utf8"), "my work\n");

      // A failed download leaves no half lab and no staging folder behind.
      starterMissing = true;
      const staged = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("class-teacher-"));
      const before = staged();
      assert.equal(await vscode.commands.executeCommand("agenticTeacher.downloadLab", items[1], path.join(dest, "failed")), undefined);
      assert.equal(fs.existsSync(path.join(dest, "failed")), false);
      assert.deepEqual(staged(), before);

      await vscode.commands.executeCommand("agenticTeacher.signOut");
      assert.deepEqual(await api.classes.getChildren(), []);
    } finally {
      Object.assign(vscode.window, dialogs);
      fs.rmSync(path.join(root(), "demo-class"), { recursive: true, force: true });
      server.close();
      fs.rmSync(dest, { recursive: true, force: true });
    }
  });

  it("adds an invitation link: mailed, shared, used, joined to a guest, and asked before another account is left", async () => {
    const server = "https://class-builder-mcp.integrations.at";
    const link = (code: string) => `https://class-builder.app/einladung#${code}`;
    const calls: string[] = [];
    const used = new Set<string>();
    const channels: Record<string, string> = { MAIL: "mail", MAIL2: "mail", LINK: "link" };
    const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });
    const guest = { session: { token: "guest", expiresAt: "2099-01-01T00:00:00Z" } };
    let me = { name: "Guest", roles: [], permissions: [], isGuest: true };
    let meStatus = 200;

    const inputs: Array<string | undefined> = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    const infos: string[] = [];
    let answer: string | undefined;
    const { fetch } = globalThis;
    const { showInputBox, showWarningMessage, showInformationMessage, showErrorMessage } = vscode.window;
    const dialogs = { showInputBox, showWarningMessage, showInformationMessage, showErrorMessage };
    Object.assign(vscode.window, {
      showInputBox: async () => inputs.shift(),
      showWarningMessage: async (message: string) => {
        warnings.push(message);
        return answer;
      },
      showErrorMessage: async (message: string) => void errors.push(message),
      showInformationMessage: async (message: string) => void infos.push(message),
    });
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      assert.ok(url.startsWith(`${server}/`), url);
      const route = url.slice(server.length);
      const body = init?.body ? (JSON.parse(String(init.body)) as { code?: string; target?: string }) : {};
      if (init?.method === "POST") calls.push(`${route.replace("/api/", "")} ${body.target ?? ""} ${body.code ?? ""}`.replace(/ +/g, " ").trim());
      const live = body.code !== undefined && body.code in channels && !used.has(body.code);
      if (route === "/api/auth/me") return meStatus === 200 ? json(200, me) : json(meStatus);
      if (route === "/api/courses") return json(200, []);
      if (route === "/api/guest/invitation") return live ? json(200, { channel: channels[body.code!], itemKind: "course", itemTitle: "Demo Class" }) : json(404);
      if (route === "/api/guest/redeem" || route === "/api/auth/guest/claim") {
        if (!live) return json(404);
        if (channels[body.code!] === "link") return json(409);
        used.add(body.code!);
        return route === "/api/guest/redeem" ? json(200, guest) : new Response(null, { status: 204 });
      }
      if (route === "/api/guest/start") return body.target === "nobody" ? json(400, { reason: "target" }) : json(200, { challengeId: "ch1", channel: "mail", target: body.target });
      if (route === "/api/guest/verify") return body.code === "123456" ? json(200, guest) : json(401);
      return json(404);
    }) as typeof globalThis.fetch;

    const config = () => vscode.workspace.getConfiguration("agenticTeacher");
    const add = async (code: string) => {
      calls.length = warnings.length = errors.length = infos.length = 0;
      return vscode.commands.executeCommand<{ serverUrl: string; authMode: string; isGuest: boolean } | null>("agenticTeacher.addInvitation", link(code));
    };
    const signOut = () => vscode.commands.executeCommand("agenticTeacher.signOut");
    try {
      await signOut();
      await config().update("serverUrl", undefined, vscode.ConfigurationTarget.Global);

      // Nothing is stored for a code that opens nothing.
      assert.equal(await add("GONE"), null);
      assert.equal(config().inspect("serverUrl")?.globalValue, undefined);

      assert.equal((await add("MAIL"))?.isGuest, true);
      assert.deepEqual(calls, ["guest/invitation MAIL", "guest/redeem MAIL"]);
      assert.equal(config().inspect("serverUrl")?.globalValue, server);

      // Another mailed code joins the signed-in guest, a shared link asks for the address.
      assert.ok(await add("MAIL2"));
      assert.deepEqual(calls, ["auth/guest/claim MAIL2"]);
      assert.deepEqual(infos, ["Invitation added."]);
      inputs.push("me@example.com", "123456");
      assert.ok(await add("LINK"));
      assert.deepEqual(calls, ["auth/guest/claim LINK", "guest/invitation LINK", "guest/start me@example.com LINK", "guest/verify 123456"]);
      assert.deepEqual(warnings, []);

      // A code already used in the browser: back in with the address alone.
      await signOut();
      answer = "Sign In";
      inputs.push("me@example.com", "123456");
      assert.ok(await add("MAIL"));
      assert.deepEqual(calls, ["guest/invitation MAIL", "guest/start me@example.com", "guest/verify 123456"]);
      assert.deepEqual(infos, []);

      await signOut();
      inputs.push("nobody");
      assert.equal(await add("LINK"), null);
      assert.deepEqual(errors, ["Could not add the invitation: Enter a valid email address or phone number."]);

      // A typo in the code asks again for the same one, another start would be held back.
      inputs.push("me@example.com", "000000", "123456");
      assert.ok(await add("LINK"));
      assert.deepEqual(calls.slice(1), ["guest/start me@example.com LINK", "guest/verify 000000", "guest/verify 123456"]);

      // A code the server no longer takes ends after five tries.
      await signOut();
      errors.length = 0;
      inputs.push("me@example.com", ...Array(5).fill("000000"));
      assert.equal(await add("LINK"), null);
      assert.deepEqual(errors, ["Could not add the invitation: The verification code is not correct or no longer valid. Start again."]);

      // The code is spent once the server has taken it: the session stays without the name.
      await signOut();
      used.delete("MAIL");
      meStatus = 503;
      assert.equal((await add("MAIL"))?.isGuest, true);
      meStatus = 200;

      // Someone else's session is left only after a yes, and the code stays unspent until then.
      me = { ...me, name: "Teacher", isGuest: false };
      await vscode.commands.executeCommand("agenticTeacher.signIn", server);
      used.delete("MAIL");
      answer = undefined;
      assert.equal(await add("MAIL"), null);
      assert.deepEqual(warnings, ['You are signed in as Teacher. Opening "Demo Class" replaces this sign-in.']);
      assert.deepEqual(calls, ["guest/invitation MAIL"]);
      answer = "Continue";
      me = { ...me, name: "Guest", isGuest: true };
      assert.equal((await add("MAIL"))?.authMode, "guest");
    } finally {
      globalThis.fetch = fetch;
      Object.assign(vscode.window, dialogs);
      await signOut();
      await config().update("serverUrl", undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it("My Learnings: shows a guest classes, bought modules, quizzes and instructions, everyone else the classes alone", async () => {
    const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });
    const course = { id: "c1", slug: "demo-class", title: "Demo Class", description: "", language: "en", moduleCount: 1, slideCount: 1, labCount: 1, demoCount: 1 };
    const file = (name: string) => [{ kind: "file", name, url: `k/sig/classes/other-class/${name}` }];
    const lists: Record<string, unknown> = {
      "/api/courses": [course],
      "/api/modules/bought": [{ id: "m7", title: "Bought Module", courseId: "c2", courseTitle: "Other Class" }],
      "/api/quizzes": [
        { id: "q1", title: "Demo Quiz", cardCount: 12, runsOnly: false },
        { id: "q2", title: "Team Quiz", cardCount: 1, runsOnly: true },
      ],
      "/api/instructions": [
        { id: "i1", title: "Shared Instruction", shared: true },
        { id: "i2", title: "Instruction of a class", shared: null },
      ],
    };
    const items: Record<string, unknown> = {
      "/api/modules/m7": {
        id: "m7",
        sequence: 7,
        slug: "07-bought",
        title: "Bought Module",
        knowledgeMarkdown: "# Bought\n",
        courseId: "c2",
        courseSlug: "other-class",
        demos: [{ id: "d1", sequence: 1, slug: "demo-1", title: "Bought Demo", downloads: file("run.sh") }],
        labs: [{ id: "l1", sequence: 1, slug: "lab-1", title: "Bought Lab", downloads: file("start.txt") }],
      },
      "/api/demos/d1": { id: "d1", moduleId: "m7", sequence: 1, slug: "demo-1", title: "Bought Demo", markdownContent: "# Demo Guide\n" },
      "/api/labs/l1": { id: "l1", moduleId: "m7", sequence: 1, slug: "lab-1", title: "Bought Lab", markdownContent: "# Lab Guide\n" },
    };
    let me = { name: "Guest", roles: [], permissions: [], isGuest: true };
    let server = "http://localhost:5056";
    const status: Record<string, number> = {};
    const calls = new Set<string>();
    const errors = new Set<string>();
    const warnings: string[] = [];

    const { fetch } = globalThis;
    const { showWarningMessage, showInformationMessage, showErrorMessage } = vscode.window;
    Object.assign(vscode.window, {
      showWarningMessage: async (message: string) => void warnings.push(message),
      showErrorMessage: async (message: string) => void errors.add(message),
      showInformationMessage: async () => undefined,
    });
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      assert.ok(url.startsWith(`${server}/`), url);
      const route = url.slice(server.length);
      calls.add(route);
      if (status[route]) return json(status[route]);
      if (route === "/api/auth/me") return json(200, me);
      if (route.startsWith("/media/")) return new Response(path.basename(route));
      const body = lists[route] ?? items[route];
      return body ? json(200, body) : json(404);
    }) as typeof globalThis.fetch;

    const signIn = () => vscode.commands.executeCommand("agenticTeacher.signIn", server);
    const tree = async () => (await api.classes.getChildren()).map((n) => api.classes.getTreeItem(n));
    const labels = async () => (await tree()).map((i) => i.label);
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), "agentic-teacher-learnings-"));
    try {
      assert.equal(api.classesView.title, "Classes");
      await signIn();
      assert.equal(api.classesView.title, "My Learnings");

      const all = await tree();
      assert.deepEqual(
        all.map((i) => [i.label, i.description, i.contextValue]),
        [
          ["Demo Class", "1 module · 1 demo · 1 lab", "course"],
          ["Bought Module", "Other Class", "module"],
          ["Demo Quiz", "quiz · 12 questions", "quiz"],
          ["Team Quiz", "quiz runs · 1 question", "quiz"],
          ["Shared Instruction", "instruction", "instruction"],
        ],
      );
      assert.deepEqual(
        all.map((i) => i.command && `${i.command.command} ${i.command.arguments![0]}`),
        [
          undefined,
          undefined,
          "vscode.open http://localhost:4200/quizzes/q1",
          "vscode.open http://localhost:4200/quizzes/settings/q2/runs",
          "vscode.open http://localhost:4200/instructions/i1",
        ],
      );
      assert.deepEqual([...errors], []);

      // A bought module opens and downloads into the folder of its class.
      const bought = (await api.classes.getChildren())[1];
      assert.equal(api.classes.getTreeItem(bought).collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
      const parts = await api.classes.getChildren(bought);
      assert.deepEqual(parts.map((n) => api.classes.getTreeItem(n).label), ["Bought Demo", "Bought Lab"]);
      const [asset] = await api.classes.getChildren(parts[1]);
      const folder = ["other-class", "07-bought"];
      for (const [command, node, rootDir, files] of [
        ["downloadModule", bought, folder, ["knowledge.md", "demos/demo-1/README.md", "demos/demo-1/run.sh", "labs/lab-1/README.md", "labs/lab-1/start.txt"]],
        ["downloadDemo", parts[0], [...folder, "demos", "demo-1"], ["README.md", "run.sh"]],
        ["downloadLab", parts[1], [...folder, "labs", "lab-1"], ["README.md", "start.txt"]],
        ["downloadAsset", asset, [...folder, "labs", "lab-1"], ["start.txt"]],
      ] as const) {
        const target = path.join(dest, command);
        const result = await vscode.commands.executeCommand<DownloadResult>(`agenticTeacher.${command}`, node, target);
        assert.equal(result.rootDir, path.join(target, ...rootDir));
        assert.deepEqual(result.files, files);
        for (const name of files) assert.ok(fs.existsSync(path.join(result.rootDir, name)), `${command} ${name}`);
      }

      // One list down, the others stay; an older server has no bought modules to report.
      status["/api/quizzes"] = 500;
      status["/api/modules/bought"] = 404;
      api.classes.refresh();
      assert.deepEqual(await labels(), ["Demo Class", "Shared Instruction"]);
      assert.deepEqual([...errors], ["Could not load the quizzes."]);
      errors.clear();
      status["/api/courses"] = status["/api/modules/bought"] = status["/api/instructions"] = 500;
      status["/api/quizzes"] = 0;
      api.classes.refresh();
      assert.deepEqual(await labels(), ["Demo Quiz", "Team Quiz"]);
      assert.deepEqual([...errors], ["Could not load the classes. Could not load the modules. Could not load the instructions."]);

      // An expired session in any list signs out.
      errors.clear();
      status["/api/quizzes"] = 401;
      api.classes.refresh();
      assert.deepEqual(await labels(), []);
      assert.ok(warnings.includes("Session expired. Sign in again."));
      assert.deepEqual([...errors], []);
      assert.equal(await api.sessions.getSession(), null);
      assert.equal(api.classesView.title, "Classes");
      for (const route of Object.keys(status)) status[route] = 0;

      // A server without a known app: nothing to click.
      server = "http://localhost:5057";
      await signIn();
      assert.deepEqual((await tree()).map((i) => i.command), Array(5).fill(undefined));
      await vscode.commands.executeCommand("agenticTeacher.signOut");

      me = { ...me, name: "Teacher", isGuest: false };
      await signIn();
      calls.clear();
      api.classes.refresh();
      assert.equal(api.classesView.title, "Classes");
      assert.deepEqual(await labels(), ["Demo Class"]);
      assert.deepEqual([...calls], ["/api/courses"]);
    } finally {
      await vscode.commands.executeCommand("agenticTeacher.signOut");
      globalThis.fetch = fetch;
      Object.assign(vscode.window, { showWarningMessage, showInformationMessage, showErrorMessage });
      await vscode.workspace.getConfiguration("agenticTeacher").update("serverUrl", undefined, vscode.ConfigurationTarget.Global);
      fs.rmSync(dest, { recursive: true, force: true });
    }
  });

  describe("a download over the learner's own files", () => {
    const course = { type: "course", course: { id: "c1", slug: "ask-class", title: "Asked Class" } };
    const download = { kind: "starter", name: "starter", url: "k/sig/classes/ask-class/starter.zip" };
    const lab = { id: "l1", sequence: 1, slug: "lab-1", title: "Asked Lab", downloads: [download] };
    const node = { type: "lab", course: { slug: "ask-class" }, module: { slug: "01-mod", sequence: 1 }, lab };
    const asset = { type: "asset", course: node.course, module: node.module, itemKind: "lab", item: lab, download };
    const labPath = "ask-class/01-mod/labs/lab-1";
    const first = ["f1.ts", "f2.ts", "f3.ts", "f4.ts", "f5.ts", "f6.ts", "f7.ts"];
    const questions: Array<{ message: string; modal?: boolean; detail: string[]; buttons: string[] }> = [];
    const infos: string[] = [];
    const errors: string[] = [];
    const warnings: string[] = [];
    let answer: string | undefined;
    let files = first;
    let failure = 0;
    let server: http.Server;
    const { showWarningMessage, showInformationMessage, showErrorMessage } = vscode.window;

    const full = (rel: string) => path.join(root(), ...rel.split("/"));
    const read = (rel: string) => fs.readFileSync(full(rel), "utf8");
    const edit = (...names: string[]) => names.forEach((name) => fs.writeFileSync(full(`${labPath}/starter/${name}`), "my work\n"));
    const clear = () => fs.rmSync(full("ask-class"), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    const staged = () => fs.readdirSync(os.tmpdir()).filter((name) => /^class-teacher-(?!test-)/.test(name));
    const run = (command: string, arg: unknown, destDir?: string) =>
      vscode.commands.executeCommand<DownloadResult | undefined>(`agenticTeacher.${command}`, arg, destDir);
    const forget = () => {
      questions.length = infos.length = errors.length = warnings.length = 0;
    };

    before(async () => {
      server = http.createServer((req, res) => {
        const json = (body: unknown) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
        const mod = { id: "m1", sequence: 1, slug: "01-mod", title: "Module", courseId: "c1", courseSlug: "ask-class", knowledgeMarkdown: "# Knowledge\n", demos: [], labs: [lab] };
        if (req.url === "/api/auth/me") return json({ name: "Learner", roles: [], permissions: [], isGuest: false });
        if (req.url === "/api/courses/c1/export") return res.writeHead(403).end();
        if (req.url === "/api/courses/c1") return json({ id: "c1", slug: "ask-class", title: "Asked Class", deployment: { guide: "# Deploy\n" }, modules: [mod] });
        if (req.url === "/api/modules/m1") return json(mod);
        if (req.url === "/api/labs/l1") return failure === 401 ? res.writeHead(401).end() : json({ ...lab, moduleId: "m1", markdownContent: "# Guide\n" });
        if (req.url === "/media/k/sig/classes/ask-class/starter.zip" && !failure) {
          res.writeHead(200, { "Content-Type": "application/zip" }).end(buildZip(files.map((name) => ({ name: `starter/${name}`, data: `// ${name}\n` }))));
          return;
        }
        res.writeHead(failure || 404).end();
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      Object.assign(vscode.window, {
        showWarningMessage: async (message: string, options?: vscode.MessageOptions, ...buttons: string[]) => {
          if (!options) return void warnings.push(message);
          questions.push({ message, modal: options.modal, detail: options.detail!.split("\n"), buttons });
          return answer;
        },
        showInformationMessage: async (message: string) => void infos.push(message),
        showErrorMessage: async (message: string) => void errors.push(message),
      });
      await vscode.commands.executeCommand("agenticTeacher.signIn", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });

    beforeEach(() => {
      clear();
      files = first;
      failure = 0;
      answer = undefined;
      forget();
    });

    after(async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("agenticTeacher.signOut");
      Object.assign(vscode.window, { showWarningMessage, showInformationMessage, showErrorMessage });
      await vscode.workspace.getConfiguration("agenticTeacher").update("serverUrl", undefined, vscode.ConfigurationTarget.Global);
      clear();
      server.close();
    });

    it("asks once in a modal and lists the files that differ, cut after five", async () => {
      await run("downloadLab", node);
      assert.equal(questions.length, 0, "nothing to ask on a first download");
      const line = (name: string) => `${labPath}/starter/${name}`;
      const before = staged();

      edit(...first);
      forget();
      assert.equal(await run("downloadLab", node), undefined);
      assert.deepEqual(questions, [
        {
          message: `7 files in ${path.basename(root())} differ from the download.`,
          modal: true,
          detail: [...first.slice(0, 5).map(line), "and 2 more"],
          buttons: ["Keep My Files", "Replace"],
        },
      ]);
      assert.deepEqual([infos, errors], [[], []], "cancel says nothing");
      assert.equal(read(line("f7.ts")), "my work\n");
      assert.deepEqual(staged(), before, "cancel leaves no staging folder");

      for (const count of [2, 5, 6]) {
        clear();
        await run("downloadLab", node);
        edit(...first.slice(0, count));
        forget();
        await run("downloadLab", node);
        assert.equal(questions[0].message, `${count} files in ${path.basename(root())} differ from the download.`);
        const names = first.slice(0, Math.min(count, 5)).map(line);
        assert.deepEqual(questions[0].detail, count > 5 ? [...names, "and 1 more"] : names);
      }
    });

    it("Keep My Files still brings what is new, Replace takes the download, and the message says what was kept", async () => {
      const result = (await run("downloadLab", node))!;
      const dir = result.rootDir;
      assert.equal(path.relative(full(labPath), dir), "");
      assert.deepEqual(infos, [`Downloaded Asked Lab (8 files) to ${dir}.`]);

      edit("f1.ts", "f2.ts");
      files = [...first, "new.ts"];
      answer = "Keep My Files";
      forget();
      const staging = staged();
      const kept = (await run("downloadLab", node))!;
      assert.equal(read(`${labPath}/starter/new.ts`), "// new.ts\n");
      assert.equal(read(`${labPath}/starter/f1.ts`), "my work\n");
      assert.equal(kept.kept, 2);
      assert.deepEqual(kept.files, ["README.md", ...files.slice(2).map((name) => `starter/${name}`)]);
      assert.deepEqual(infos, [`Downloaded Asked Lab (7 files) to ${dir}. Kept 2 files of yours.`]);
      assert.equal(kept.guideFile, path.join(dir, "README.md"));
      assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase(), kept.guideFile!.toLowerCase(), "the guide opens from the learner's folder");
      assert.deepEqual(staged(), staging);

      answer = "Replace";
      forget();
      const replaced = (await run("downloadLab", node))!;
      assert.equal(read(`${labPath}/starter/f1.ts`), "// f1.ts\n");
      assert.equal(read(`${labPath}/starter/f2.ts`), "// f2.ts\n");
      assert.equal(replaced.kept, 0);
      assert.deepEqual(infos, [`Downloaded Asked Lab (9 files) to ${dir}.`]);
      assert.deepEqual(staged(), staging);
    });

    it("a folder argument asks nothing, shows no message, keeps the learner's files and brings the missing ones", async () => {
      await run("downloadLab", node);
      edit("f1.ts");
      fs.rmSync(full(`${labPath}/starter/f2.ts`));
      answer = "Replace";
      forget();
      const result = (await run("downloadLab", node, root()))!;
      assert.deepEqual([questions, infos], [[], []]);
      assert.equal(result.kept, 1);
      assert.equal(result.files.includes("starter/f1.ts"), false);
      assert.equal(read(`${labPath}/starter/f1.ts`), "my work\n");
      assert.equal(read(`${labPath}/starter/f2.ts`), "// f2.ts\n");
    });

    it("protects a class downloaded as a learner, without export rights, the same way", async () => {
      const result = (await run("downloadClass", course))!;
      assert.equal(result.mode, "learner");
      assert.equal(path.relative(full("ask-class"), result.rootDir), "");
      for (const rel of result.files) assert.ok(fs.existsSync(path.join(result.rootDir, rel)), rel);

      fs.writeFileSync(full("ask-class/deployment.md"), "my notes\n");
      edit("f1.ts");
      answer = "Keep My Files";
      forget();
      const kept = (await run("downloadClass", course))!;
      assert.deepEqual(questions[0].detail.sort(), [`${labPath}/starter/f1.ts`, "ask-class/deployment.md"]);
      assert.equal(read("ask-class/deployment.md"), "my notes\n");
      assert.equal(kept.files.length, result.files.length - 2);
      assert.deepEqual(infos, [`Downloaded Asked Class (${kept.files.length} files) to ${result.rootDir}. Kept 2 files of yours.`]);
    });

    it("places a single asset in its lab folder and protects it there", async () => {
      files = ["only.ts"];
      const result = (await run("downloadAsset", asset))!;
      assert.equal(path.relative(full(labPath), result.rootDir), "");
      assert.deepEqual(infos, [`Downloaded starter (1 file) to ${result.rootDir}.`]);

      edit("only.ts");
      answer = "Keep My Files";
      forget();
      await run("downloadAsset", asset);
      assert.equal(questions[0].message, `1 file in ${path.basename(root())} differs from the download.`);
      assert.deepEqual(questions[0].detail, [`${labPath}/starter/only.ts`]);
      assert.deepEqual(infos, [`Downloaded starter (0 files) to ${result.rootDir}. Kept 1 file of yours.`]);
    });

    it("leaves the lab as it was when the download fails, cannot be placed or the sign in has expired", async () => {
      await run("downloadLab", node);
      const guide = `${labPath}/README.md`;
      fs.writeFileSync(full(guide), "my guide\n");
      const staging = staged();
      answer = "Replace";

      failure = 500;
      forget();
      assert.equal(await run("downloadLab", node), undefined);
      assert.equal(read(guide), "my guide\n");
      assert.equal(errors.length, 1);
      assert.match(errors[0], /^Download Lab: Asked Lab failed: .*500/);
      assert.deepEqual([questions, infos], [[], []]);
      assert.deepEqual(staged(), staging);

      failure = 0;
      files = [...first, "new.ts"];
      fs.rmSync(full(`${labPath}/starter/f7.ts`));
      fs.mkdirSync(full(`${labPath}/starter/f7.ts`));
      forget();
      assert.equal(await run("downloadLab", node), undefined);
      assert.match(errors[0], /^Download Lab: Asked Lab failed: There is a folder at .*f7\.ts\. Rename it and download again\.$/);
      assert.equal(read(guide), "my guide\n");
      assert.equal(fs.existsSync(full(`${labPath}/starter/new.ts`)), false, "nothing is placed");
      assert.deepEqual([questions, infos], [[], []]);
      assert.deepEqual(staged(), staging);

      failure = 401;
      forget();
      assert.equal(await run("downloadLab", node), undefined);
      assert.deepEqual(warnings, ["Session expired. Sign in again."]);
      assert.deepEqual([errors, questions, infos], [[], [], []]);
      assert.equal(read(guide), "my guide\n");
      assert.deepEqual(staged(), staging);
    });
  });
});
