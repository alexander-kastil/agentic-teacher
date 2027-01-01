// The teacher: commands, walkthrough, the Corrections, Profiles and Progress views and their watcher.
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { TeacherApi } from "../../src/extension";
import { all, parse, text, texts } from "../dom";
import { activate, root, until, watching } from "./helpers";

describe("Class Teacher extension", () => {
  let api: TeacherApi;
  const logFile = (name: string) => path.join(root(), ".work", "agentic-teacher", "log", name);
  const feedback = () => fs.readFileSync(logFile("feedback.jsonl"), "utf8").trimEnd().split("\n");

  before(async () => {
    api = await activate();
  });

  it("registers its commands", async () => {
    const registered = await vscode.commands.getCommands(true);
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
      "agenticTeacher.openClassesPage",
      "agenticTeacher.downloadClass",
      "agenticTeacher.downloadClassAssets",
      "agenticTeacher.downloadModule",
      "agenticTeacher.downloadDemo",
      "agenticTeacher.downloadLab",
      "agenticTeacher.downloadAsset",
      "agenticTeacher.downloadFiles",
      "agenticTeacher.openInLearnings",
    ]) {
      assert.ok(registered.includes(id), `${id} registered`);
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
    assert.equal(fs.existsSync(logFile("feedback.jsonl")), false, "fresh workspace copy has no feedback yet");
    const entry = api.corrections.getChildren(api.corrections.getChildren()[0])[0];
    await vscode.commands.executeCommand("agenticTeacher.agree", entry);
    const lines = feedback();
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
    const lines = feedback();
    assert.equal(lines.length, 2);
    const fb = JSON.parse(lines[1]);
    assert.deepEqual([fb.verdict, fb.kind, fb.index, fb.comment], ["disagree", "review", 1, "render is a lookup table"]);
  });

  it("Show Correction opens a webview with the held action", async () => {
    const entry = api.corrections.getChildren(api.corrections.getChildren()[0])[0];
    const panel = (await vscode.commands.executeCommand("agenticTeacher.showCorrection", entry)) as vscode.WebviewPanel;
    assert.ok(panel);
    const doc = parse(panel.webview.html);
    assert.deepEqual(texts(doc, "h2"), ["Violations", "Held action"]);
    assert.match(texts(doc, "pre").join(), /export function load\(\): any/);
    assert.ok(texts(doc, "td").includes("Descriptive names"));
    const shown = all(doc, "body").map(text).join();
    assert.match(shown, /Clean Code, chapter 2/);
    assert.match(shown, /socratic/);
    assert.match(shown, /suspicious/);
    panel.dispose();
  });

  describe("what the mod writes while VS Code is open", () => {
    before(watching);

    it("picks up a new session file written by the mod", async () => {
      const line = { at: Date.now(), kind: "gate", profile: "clean-code", path: "src/app.ts", verdict: "hold", rule: "No any types", note: "live", sentChars: 1 };
      fs.writeFileSync(logFile("sess-live.jsonl"), JSON.stringify(line) + "\n");
      await until(() => api.corrections.sessions[0]?.id === "sess-live", "the watcher refreshed the tree", api.corrections.onDidChangeTreeData);
      assert.equal(api.statusBar.text, "$(mortar-board) Teacher: 3 held · 3 notes");
    });

    it("picks up a progress.json rewrite by the mod", async () => {
      const next = {
        updatedAt: Date.now(),
        masterAfter: 3,
        profiles: { "clean-code": { "No any types": { holds: 3, passesSinceHold: 3, mastered: true } } },
      };
      fs.writeFileSync(logFile("progress.json"), JSON.stringify(next));
      const mastered = () => api.progress.progress?.profiles["clean-code"]?.["No any types"]?.mastered === true;
      await until(mastered, "the watcher refreshed the Progress view", api.progress.onDidChangeTreeData);
      assert.deepEqual(api.progress.getChildren().map((n) => api.progress.getTreeItem(n).label), ["clean-code"]);
    });
  });
});
