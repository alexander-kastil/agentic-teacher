// The Classes view: browsing a class and its module, every way of downloading, and what a second download does.
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DownloadResult } from "../../src/classDownloader";
import type { TeacherApi } from "../../src/extension";
import { activate, buildZip, listen, replace, root, sendJson, signIn, signOut } from "./helpers";

describe("the Classes view", () => {
  let api: TeacherApi;

  before(async () => {
    api = await activate();
  });

  it("browses courses, modules, demos, labs and assets and downloads them to disk", async () => {
    const starterZip = buildZip([{ name: "starter/index.ts", data: "export const a = 1;\n" }]);
    const exportZip = buildZip([
      { name: "class-builder-course.json", data: JSON.stringify({ slug: "demo-class", title: "Demo Class" }) },
      { name: "01-intro/labs/lab-1/README.md", data: "# Exported Lab\n" },
    ]);
    const assetsZip = buildZip([{ name: "01-intro/demos/demo-1/run.sh", data: "echo hi\n" }]);
    let starterMissing = false;

    const downloads = "k/sig/classes/demo-class/class-builder/downloads";
    const lab = { id: "l1", sequence: 1, slug: "lab-1", title: "First Lab" };
    const demo = { id: "d1", sequence: 1, slug: "demo-1", title: "First Demo" };
    const summary = { id: "m1", sequence: 1, slug: "01-intro", title: "Introduction", slideCount: 1, labCount: 1, demoCount: 1 };
    const course = { id: "c1", slug: "demo-class", title: "Demo Class", description: "", language: "en" };
    const answers: Record<string, unknown> = {
      "/api/auth/me": { name: "Test User", roles: ["Administrator"], permissions: ["*"], isGuest: false },
      "/api/courses": [{ ...course, moduleCount: 1, slideCount: 1, labCount: 1, demoCount: 1 }],
      "/api/courses/c1": { ...course, modules: [{ ...summary, labs: [lab], demos: [demo] }] },
      "/api/modules/m1": {
        id: "m1",
        sequence: 1,
        slug: "01-intro",
        title: "Introduction",
        knowledgeMarkdown: "# Intro\n",
        courseId: "c1",
        courseSlug: "demo-class",
        assetsUrl: "k/sig/classes/demo-class/class-builder/assets/demo-class-assets.zip",
        labs: [{ ...lab, downloads: [{ kind: "starter", name: "starter", url: `${downloads}/starter.zip` }] }],
        demos: [{ ...demo, downloads: [{ kind: "file", name: "run.sh", url: `${downloads}/run.sh` }] }],
      },
      "/api/labs/l1": { ...lab, moduleId: "m1", markdownContent: "# First Lab Guide\n" },
      "/api/demos/d1": { ...demo, moduleId: "m1", markdownContent: "# First Demo Guide\n" },
    };
    const files: Record<string, [string, Buffer | string]> = {
      "/api/courses/c1/export": ["application/zip", exportZip],
      [`/media/${downloads}/starter.zip`]: ["application/zip", starterZip],
      [`/media/${downloads}/run.sh`]: ["text/plain", "echo hi\n"],
      "/media/k/sig/classes/demo-class/class-builder/assets/demo-class-assets.zip": ["application/zip", assetsZip],
    };
    const { server, base } = await listen((req, res) => {
      const url = req.url!;
      if (answers[url]) return sendJson(res, answers[url]);
      const file = starterMissing && url.endsWith("/starter.zip") ? undefined : files[url];
      if (file) return void res.writeHead(200, { "Content-Type": file[0] }).end(file[1]);
      res.writeHead(404).end();
    });

    const dest = fs.mkdtempSync(path.join(os.tmpdir(), "agentic-teacher-ext-dl-"));
    const questions: string[] = [];
    let answer: string | undefined;
    const restore = replace(vscode.window, {
      showWarningMessage: async (message: string) => {
        questions.push(message);
        return answer;
      },
      showInformationMessage: async () => undefined,
    });
    try {
      await signIn(base);
      const courses = await api.classes.getChildren();
      assert.equal(courses.length, 1);
      assert.equal(api.classes.getTreeItem(courses[0]).label, "Demo Class");

      const modules = await api.classes.getChildren(courses[0]);
      assert.equal(modules.length, 1);
      assert.equal(api.classes.getTreeItem(modules[0]).label, "1. Introduction");

      const sections = await api.classes.getChildren(modules[0]);
      const labelsOf = (nodes: typeof sections) => nodes.map((n) => api.classes.getTreeItem(n).label);
      assert.deepEqual(labelsOf(sections), ["Demos", "Labs", "Download all class assets"]);
      assert.deepEqual(api.classes.getTreeItem(modules[0]).command?.arguments, [{ courseId: "c1", moduleId: "m1", choice: { kind: "teaching" } }]);
      assert.deepEqual(
        sections.map((n) => (api.classes.getTreeItem(n).iconPath as vscode.ThemeIcon).id),
        ["play-circle", "beaker", "cloud-download"],
      );
      const items = [...(await api.classes.getChildren(sections[0])), ...(await api.classes.getChildren(sections[1]))];
      assert.deepEqual(labelsOf(items), ["1. First Demo", "1. First Lab"]);
      for (const item of items.map((n) => api.classes.getTreeItem(n))) {
        assert.equal(item.collapsibleState, vscode.TreeItemCollapsibleState.None, "an entry is a leaf");
        assert.equal(item.description, undefined);
        assert.equal(item.command?.command, "agenticTeacher.openInLearnings");
      }
      assert.deepEqual(items.map((n) => api.classes.getTreeItem(n).contextValue), ["demo-files", "lab-files"]);
      const labNode = items[1];
      assert.ok(labNode.type === "lab");
      const labAsset = api.classes.assetNode(labNode.context, "lab", "l1", 0)!;

      const download = async (command: string, node: unknown, folder: string) =>
        (await vscode.commands.executeCommand(`agenticTeacher.${command}`, node, path.join(dest, folder))) as DownloadResult;
      const content = (result: DownloadResult, ...file: string[]) => fs.readFileSync(path.join(result.rootDir, ...file), "utf8");

      const classRes = await download("downloadClass", courses[0], "cls");
      assert.equal(content(classRes, "01-intro", "labs", "lab-1", "README.md"), "# Exported Lab\n");

      const labRes = await download("downloadLab", labNode, "lab");
      assert.equal(content(labRes, "README.md"), "# First Lab Guide\n");
      assert.equal(content(labRes, "starter", "index.ts"), "export const a = 1;\n");

      const demoRes = await download("downloadDemo", items[0], "demo");
      assert.equal(content(demoRes, "README.md"), "# First Demo Guide\n");
      assert.equal(content(demoRes, "run.sh"), "echo hi\n");

      assert.equal(content(await download("downloadAsset", labAsset, "asset"), "starter", "index.ts"), "export const a = 1;\n");
      assert.equal(content(await download("downloadClassAssets", courses[0], "all-assets"), "01-intro", "demos", "demo-1", "run.sh"), "echo hi\n");
      // The icon on an entry loads its one file.
      assert.equal(content(await download("downloadFiles", labNode, "icon"), "starter", "index.ts"), "export const a = 1;\n");

      // A second download never replaces the learner's own work without asking.
      const starter = path.join("demo-class", "01-intro", "labs", "lab-1", "starter", "index.ts");
      const guide = path.join("demo-class", "01-intro", "labs", "lab-1", "README.md");
      const readRoot = (rel: string) => fs.readFileSync(path.join(root(), rel), "utf8");
      const ways: Array<[string, unknown, string, string]> = [
        ["downloadClass", courses[0], guide, "# Exported Lab\n"],
        ["downloadClassAssets", courses[0], path.join("demo-class", "01-intro", "demos", "demo-1", "run.sh"), "echo hi\n"],
        ["downloadModule", modules[0], starter, "export const a = 1;\n"],
        ["downloadDemo", items[0], path.join("demo-class", "01-intro", "demos", "demo-1", "run.sh"), "echo hi\n"],
        ["downloadLab", labNode, starter, "export const a = 1;\n"],
        ["downloadAsset", labAsset, starter, "export const a = 1;\n"],
      ];
      for (const [command, node, rel, original] of ways) {
        fs.rmSync(path.join(root(), "demo-class"), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
      await download("downloadLab", labNode, "lab");
      assert.equal(content(labRes, "starter", "index.ts"), "my work\n");

      // A failed download leaves no half lab and no staging folder behind.
      starterMissing = true;
      const staged = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("class-teacher-"));
      const before = staged();
      assert.equal(await download("downloadLab", labNode, "failed"), undefined);
      assert.equal(fs.existsSync(path.join(dest, "failed")), false);
      assert.deepEqual(staged(), before);

      await signOut();
      assert.deepEqual(await api.classes.getChildren(), []);
    } finally {
      restore();
      fs.rmSync(path.join(root(), "demo-class"), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      server.close();
      fs.rmSync(dest, { recursive: true, force: true });
    }
  });
});
