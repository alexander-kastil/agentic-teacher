// A download over the learner's own files: the one question, what is kept, and what a failure leaves.
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { DownloadResult } from "../../src/classDownloader";
import { activate, buildZip, forgetServerUrl, listen, replace, root, sendJson, signIn, signOut } from "./helpers";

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
  let restore = () => {};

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
    await activate();
    const zip = (folder: string, line: string) => buildZip(files.map((name) => ({ name: `${folder}/${name}`, data: `// ${line}${name}\n` })));
    const listening = await listen((req, res) => {
      const mod = { id: "m1", sequence: 1, slug: "01-mod", title: "Module", courseId: "c1", courseSlug: "ask-class", knowledgeMarkdown: "# Knowledge\n", demos: [], labs: [lab] };
      if (req.url === "/api/auth/me") return sendJson(res, { name: "Learner", roles: [], permissions: [], isGuest: false });
      if (req.url === "/api/courses/c1/export") return void res.writeHead(403).end();
      if (req.url === "/api/courses/c1") return sendJson(res, { id: "c1", slug: "ask-class", title: "Asked Class", deployment: { guide: "# Deploy\n" }, modules: [mod] });
      if (req.url === "/api/modules/m1") return sendJson(res, mod);
      if (req.url === "/api/labs/l1") return failure === 401 ? void res.writeHead(401).end() : sendJson(res, { ...lab, moduleId: "m1", markdownContent: "# Guide\n" });
      if (req.url === "/media/k/sig/classes/ask-class/starter.zip" && !failure) {
        return void res.writeHead(200, { "Content-Type": "application/zip" }).end(zip("starter", ""));
      }
      if (req.url === "/media/k/sig/classes/ask-class/solution.zip") {
        return void res.writeHead(200, { "Content-Type": "application/zip" }).end(zip("solution", "solved "));
      }
      res.writeHead(failure || 404).end();
    });
    server = listening.server;
    restore = replace(vscode.window, {
      showWarningMessage: async (message: string, options?: vscode.MessageOptions, ...buttons: string[]) => {
        if (!options) return void warnings.push(message);
        questions.push({ message, modal: options.modal, detail: options.detail!.split("\n"), buttons });
        return answer;
      },
      showInformationMessage: async (message: string) => void infos.push(message),
      showErrorMessage: async (message: string) => void errors.push(message),
    });
    await signIn(listening.base);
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
    await signOut();
    restore();
    await forgetServerUrl();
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

  it("takes starter and solution in one go, beside each other, with one question and one message", async () => {
    files = ["only.ts"];
    const pair = { ...node, lab: { ...lab, downloads: [download, { kind: "solution", name: "solution", url: "k/sig/classes/ask-class/solution.zip" }] } };
    const result = (await run("downloadFiles", pair))!;
    assert.equal(path.relative(full(labPath), result.rootDir), "");
    assert.equal(read(`${labPath}/starter/only.ts`), "// only.ts\n");
    assert.equal(read(`${labPath}/solution/only.ts`), "// solved only.ts\n");
    assert.deepEqual(infos, [`Downloaded Asked Lab (2 files) to ${result.rootDir}.`]);

    edit("only.ts");
    fs.writeFileSync(full(`${labPath}/solution/only.ts`), "my work\n");
    answer = "Keep My Files";
    forget();
    await run("downloadFiles", pair);
    assert.equal(questions.length, 1);
    assert.deepEqual(questions[0].detail.sort(), [`${labPath}/solution/only.ts`, `${labPath}/starter/only.ts`]);
    assert.equal(read(`${labPath}/solution/only.ts`), "my work\n");
    assert.deepEqual(infos, [`Downloaded Asked Lab (0 files) to ${result.rootDir}. Kept 2 files of yours.`]);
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
