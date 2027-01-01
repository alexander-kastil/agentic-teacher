// The Classes view as My Learnings: what a guest holds, what everyone else sees, and lists that fail.
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DownloadResult } from "../../src/classDownloader";
import type { TeacherApi } from "../../src/extension";
import { activate, answer, forgetServerUrl, replace, signIn as signInTo, signOut } from "./helpers";

describe("My Learnings in the side bar", () => {
  let api: TeacherApi;

  before(async () => {
    api = await activate();
  });

  it("shows a guest classes, bought modules, quizzes and instructions, everyone else the classes alone", async () => {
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
    const calls: string[] = [];
    const errors = new Set<string>();
    const warnings: string[] = [];

    const dialogs = replace(vscode.window, {
      showWarningMessage: async (message: string) => void warnings.push(message),
      showErrorMessage: async (message: string) => void errors.add(message),
      showInformationMessage: async () => undefined,
    });
    const network = replace(globalThis, {
      fetch: (async (input: string | URL) => {
        const url = String(input);
        assert.ok(url.startsWith(`${server}/`), url);
        const route = url.slice(server.length);
        calls.push(route);
        if (status[route]) return answer(status[route]);
        if (route === "/api/auth/me") return answer(200, me);
        if (route.startsWith("/media/")) return new Response(path.basename(route));
        const body = lists[route] ?? items[route];
        return body ? answer(200, body) : answer(404);
      }) as typeof globalThis.fetch,
    });

    const signIn = () => signInTo(server);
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
          "agenticTeacher.openInLearnings [object Object]",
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
      assert.deepEqual(parts.map((n) => api.classes.getTreeItem(n).label), ["Demos", "Labs"]);
      const entries = [...(await api.classes.getChildren(parts[0])), ...(await api.classes.getChildren(parts[1]))];
      assert.deepEqual(entries.map((n) => api.classes.getTreeItem(n).label), ["1. Bought Demo", "1. Bought Lab"]);
      const boughtLab = entries[1];
      assert.ok(boughtLab.type === "lab");
      const asset = api.classes.assetNode(boughtLab.context, "lab", "l1", 0)!;
      const folder = ["other-class", "07-bought"];
      for (const [command, node, rootDir, files] of [
        ["downloadModule", bought, folder, ["knowledge.md", "demos/demo-1/README.md", "demos/demo-1/run.sh", "labs/lab-1/README.md", "labs/lab-1/start.txt"]],
        ["downloadDemo", entries[0], [...folder, "demos", "demo-1"], ["README.md", "run.sh"]],
        ["downloadLab", entries[1], [...folder, "labs", "lab-1"], ["README.md", "start.txt"]],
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

      // A server without a known app: only the bought module opens, in My Learnings.
      server = "http://localhost:5057";
      await signIn();
      assert.deepEqual((await tree()).map((i) => i.command?.command), [undefined, "agenticTeacher.openInLearnings", undefined, undefined, undefined]);
      await signOut();

      me = { ...me, name: "Teacher", isGuest: false };
      await signIn();
      calls.length = 0;
      api.classes.refresh();
      assert.equal(api.classesView.title, "Classes");
      // Two who ask at once wait for the same answer.
      assert.deepEqual(await Promise.all([labels(), labels()]), [["Demo Class"], ["Demo Class"]]);
      assert.deepEqual(calls, ["/api/courses"]);
    } finally {
      await signOut();
      network();
      dialogs();
      await forgetServerUrl();
      fs.rmSync(dest, { recursive: true, force: true });
    }
  });
});
