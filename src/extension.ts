import * as vscode from "vscode";
import * as path from "node:path";
import { SessionManager } from "./authFlow";
import type { StoredSession } from "./classClient";
import { LearningsPage, registerClassesPage } from "./classesPanel";
import { registerClassCommands } from "./classCommands";
import { ClassTreeNode, ClassesProvider } from "./classesTree";
import {
  Correction,
  FeedbackLine,
  LOG_DIR,
  Profile,
  ProfileRule,
  Progress,
  RuleProgress,
  Session,
  TEACHER_DIR,
  Verdict,
  Violation,
  appendFeedback,
  buildFeedback,
  correctionFields,
  correctionKey,
  correctionKindLabel,
  escapeHtml,
  readFeedback,
  readProfiles,
  readProgress,
  readSessions,
  totals,
  violationsText,
} from "./logModel";

type CorrectionNode =
  | { type: "session"; session: Session }
  | { type: "correction"; correction: Correction }
  | { type: "violation"; correction: Correction; violation: Violation; index: number };
type ProfileNode = { type: "profile"; profile: Profile } | { type: "rule"; profile: Profile; rule: ProfileRule };
type ProgressNode =
  | { type: "profile"; name: string; rules: Array<[string, RuleProgress]> }
  | { type: "rule"; profile: string; rule: string; progress: RuleProgress };

/** Walkthrough id from package.json contributes.walkthroughs. */
export const WALKTHROUGH_ID = "getStarted";

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

const logDir = (root: string) => path.join(root, ...LOG_DIR.split("/"));
const teacherDir = (root: string) => path.join(root, ...TEACHER_DIR.split("/"));

export class CorrectionsProvider implements vscode.TreeDataProvider<CorrectionNode> {
  private readonly changed = new vscode.EventEmitter<CorrectionNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  sessions: Session[] = [];
  feedback = new Map<string, FeedbackLine>();

  constructor() {
    this.reload();
  }

  reload(): void {
    const root = workspaceRoot();
    this.sessions = root ? readSessions(logDir(root)) : [];
    this.feedback = root ? readFeedback(logDir(root)) : new Map();
    this.changed.fire(undefined);
  }

  getChildren(node?: CorrectionNode): CorrectionNode[] {
    if (!node) return this.sessions.map((session) => ({ type: "session", session }));
    if (node.type === "session") return node.session.corrections.map((correction) => ({ type: "correction", correction }));
    if (node.type === "correction" && node.correction.violations.length > 1)
      return node.correction.violations.map((violation, index) => ({ type: "violation", correction: node.correction, violation, index }));
    return [];
  }

  getTreeItem(node: CorrectionNode): vscode.TreeItem {
    if (node.type === "session") {
      const s = node.session;
      const item = new vscode.TreeItem(s.id, vscode.TreeItemCollapsibleState.Collapsed);
      const when = s.lastAt ? new Date(s.lastAt).toLocaleString() : "";
      item.description = `${s.holds} held · ${s.notes} notes · ${s.passes} passed${when ? ` · ${when}` : ""}`;
      item.tooltip = `${s.file}${s.malformed ? `\n${s.malformed} malformed line(s) skipped` : ""}`;
      item.iconPath = new vscode.ThemeIcon("history");
      item.contextValue = "session";
      if (this.sessions[0] === s) item.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
      return item;
    }
    if (node.type === "violation") {
      const v = node.violation;
      const item = new vscode.TreeItem(v.rule || "(no rule)", vscode.TreeItemCollapsibleState.None);
      item.description = v.source ? `Source: ${v.source}` : "";
      item.tooltip = `${v.note || "(no note)"}${v.source ? `\nSource: ${v.source}` : ""}`;
      item.iconPath = new vscode.ThemeIcon("law");
      item.contextValue = "violation";
      return item;
    }
    const c = node.correction;
    const fb = this.feedback.get(correctionKey(c));
    const many = c.violations.length > 1;
    const item = new vscode.TreeItem(c.rule || "(no rule)", many ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    const verdict = fb ? (fb.verdict === "agree" ? " · agreed" : " · disagreed") : "";
    const more = many ? ` · +${c.violations.length - 1} more` : "";
    item.description = `${c.profile}${c.path ? ` · ${c.path}` : ""}${more}${verdict}`;
    let tip = `${correctionKindLabel(c)}\n\n${violationsText(c)}`;
    if (c.kind === "gate") tip += `\n\nMode: ${c.mode || "(not logged)"} · Precheck: ${c.precheck || "(none)"}`;
    if (fb?.comment) tip += `\n\nYour comment: ${fb.comment}`;
    item.tooltip = tip;
    item.iconPath = fb
      ? new vscode.ThemeIcon(fb.verdict === "agree" ? "thumbsup-filled" : "thumbsdown-filled")
      : new vscode.ThemeIcon(c.kind === "gate" && c.verdict !== "note" ? "debug-pause" : "comment");
    item.contextValue = "correction";
    const root = workspaceRoot();
    if (c.path && root) {
      const uri = path.isAbsolute(c.path) ? vscode.Uri.file(c.path) : vscode.Uri.file(path.join(root, c.path));
      item.command = { command: "vscode.open", title: "Open File", arguments: [uri] };
    }
    return item;
  }

  allCorrections(): Correction[] {
    return this.sessions.flatMap((s) => s.corrections);
  }
}

export class ProfilesProvider implements vscode.TreeDataProvider<ProfileNode> {
  private readonly changed = new vscode.EventEmitter<ProfileNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  profiles: Profile[] = [];

  constructor() {
    this.reload();
  }

  reload(): void {
    const root = workspaceRoot();
    this.profiles = root ? readProfiles(teacherDir(root)) : [];
    this.changed.fire(undefined);
  }

  getChildren(node?: ProfileNode): ProfileNode[] {
    if (!node) return this.profiles.map((profile) => ({ type: "profile", profile }));
    if (node.type === "profile") return node.profile.rules.map((rule) => ({ type: "rule", profile: node.profile, rule }));
    return [];
  }

  getTreeItem(node: ProfileNode): vscode.TreeItem {
    if (node.type === "profile") {
      const p = node.profile;
      const item = new vscode.TreeItem(p.name, p.rules.length ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
      item.description = p.hasFrontMatter ? `gate: ${p.gate.join(", ") || "none"}` : "no front matter";
      item.tooltip = `${p.file}\napplies: ${p.applies.join(", ") || "all"}\nwatch: ${p.watch.join(", ") || "prompt, edit"}`;
      item.iconPath = new vscode.ThemeIcon("mortar-board");
      item.command = { command: "vscode.open", title: "Open Profile", arguments: [vscode.Uri.file(p.file)] };
      return item;
    }
    const item = new vscode.TreeItem(node.rule.heading, vscode.TreeItemCollapsibleState.None);
    item.iconPath = new vscode.ThemeIcon("law");
    const pos = new vscode.Position(node.rule.line, 0);
    item.command = {
      command: "vscode.open",
      title: "Open Rule",
      arguments: [vscode.Uri.file(node.profile.file), { selection: new vscode.Range(pos, pos) }],
    };
    return item;
  }
}

export class ProgressProvider implements vscode.TreeDataProvider<ProgressNode> {
  private readonly changed = new vscode.EventEmitter<ProgressNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  progress: Progress | null = null;

  constructor() {
    this.reload();
  }

  reload(): void {
    const root = workspaceRoot();
    this.progress = root ? readProgress(logDir(root)) : null;
    this.changed.fire(undefined);
  }

  getChildren(node?: ProgressNode): ProgressNode[] {
    const p = this.progress;
    if (!p) return [];
    if (!node)
      return Object.keys(p.profiles)
        .sort()
        .map((name) => ({ type: "profile", name, rules: Object.entries(p.profiles[name]) }));
    if (node.type === "profile") return node.rules.map(([rule, progress]) => ({ type: "rule", profile: node.name, rule, progress }));
    return [];
  }

  getTreeItem(node: ProgressNode): vscode.TreeItem {
    if (node.type === "profile") {
      const mastered = node.rules.filter(([, r]) => r.mastered).length;
      const item = new vscode.TreeItem(node.name, node.rules.length ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
      item.description = `${mastered} of ${node.rules.length} mastered`;
      item.iconPath = new vscode.ThemeIcon("mortar-board");
      item.contextValue = "progressProfile";
      return item;
    }
    const r = node.progress;
    const item = new vscode.TreeItem(node.rule, vscode.TreeItemCollapsibleState.None);
    item.description = `${r.holds} holds · ${r.passesSinceHold} passes since hold`;
    const after = this.progress?.masterAfter ?? 3;
    item.tooltip = r.mastered
      ? `Mastered: ${r.passesSinceHold} passes since the last hold (needs ${after}). Violations are now notes, not holds.`
      : `${r.holds} holds, ${r.passesSinceHold} of ${after} passes since the last hold needed to master it.`;
    item.iconPath = new vscode.ThemeIcon(r.mastered ? "check" : "circle-large-outline");
    item.contextValue = r.mastered ? "progressRuleMastered" : "progressRule";
    return item;
  }
}

function asCorrection(arg: unknown): Correction | undefined {
  const a = arg as CorrectionNode | Correction | undefined;
  if (!a) return undefined;
  if ("type" in a) return a.type === "correction" || a.type === "violation" ? a.correction : undefined;
  if ("entryAt" in a) return a;
  return undefined;
}

export interface TeacherApi {
  corrections: CorrectionsProvider;
  profiles: ProfilesProvider;
  progress: ProgressProvider;
  classes: ClassesProvider;
  classesView: vscode.TreeView<ClassTreeNode>;
  sessions: SessionManager;
  statusBar: vscode.StatusBarItem;
  /** The My Learnings tab, which takes what its page sends. */
  learnings: LearningsPage;
  refresh(): void;
}

export function activate(context: vscode.ExtensionContext): TeacherApi {
  const corrections = new CorrectionsProvider();
  const profiles = new ProfilesProvider();
  const progress = new ProgressProvider();
  const sessions = new SessionManager(context);
  const classes = new ClassesProvider(sessions);
  const classesView = vscode.window.createTreeView("agenticTeacher.classes", { treeDataProvider: classes });
  const showTitle = (s: StoredSession | null) => {
    classesView.title = s?.isGuest ? "My Learnings" : "Classes";
  };
  sessions.onDidChange(showTitle);
  void sessions.getSession().then((s) => {
    showTitle(s);
    return vscode.commands.executeCommand("setContext", "agenticTeacher.signedIn", s !== null);
  });
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusBar.command = "agenticTeacher.openClassesPage";
  statusBar.tooltip = "Class Teacher: My Learnings";

  const updateStatus = () => {
    const t = totals(corrections.sessions);
    statusBar.text = `$(mortar-board) Teacher: ${t.holds} held · ${t.notes} notes`;
    if (workspaceRoot()) statusBar.show();
    else statusBar.hide();
    void vscode.commands.executeCommand("setContext", "agenticTeacher.hasLog", corrections.sessions.length > 0);
  };
  const refresh = () => {
    corrections.reload();
    profiles.reload();
    progress.reload();
    updateStatus();
  };
  updateStatus();

  const record = (arg: unknown, verdict: Verdict, comment?: string): FeedbackLine | undefined => {
    const c = asCorrection(arg);
    const root = workspaceRoot();
    if (!c || !root) {
      void vscode.window.showWarningMessage("Class Teacher: select a correction in the Corrections view first.");
      return undefined;
    }
    const line = buildFeedback(c, verdict, comment);
    appendFeedback(logDir(root), line);
    corrections.reload();
    return line;
  };

  const pick = async (): Promise<Correction | undefined> => {
    const all = corrections.allCorrections();
    if (all.length === 0) {
      void vscode.window.showInformationMessage("Class Teacher: no corrections logged in this workspace.");
      return undefined;
    }
    const chosen = await vscode.window.showQuickPick(
      all.map((c) => ({ label: c.rule || "(no rule)", description: `${c.profile}${c.path ? ` · ${c.path}` : ""}`, detail: c.note, c })),
      { placeHolder: "Pick a correction to show" },
    );
    return chosen?.c;
  };

  const show = (c: Correction) => {
    const panel = vscode.window.createWebviewPanel("agenticTeacher.correction", `Correction: ${c.rule || "(no rule)"}`, vscode.ViewColumn.Active, {
      enableScripts: false,
    });
    const fb = corrections.feedback.get(correctionKey(c));
    const rows = correctionFields(c)
      .concat(fb ? [["Your verdict", `${fb.verdict}${fb.comment ? `: ${fb.comment}` : ""}`] as [string, string]] : [])
      .map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`)
      .join("");
    const violations =
      c.violations.length > 0
        ? `<h2>Violations</h2><table><tr><th>Rule</th><th>Note</th><th>Source</th></tr>${c.violations
            .map((v) => `<tr><td>${escapeHtml(v.rule || "(no rule)")}</td><td>${escapeHtml(v.note || "(no note)")}</td><td>${escapeHtml(v.source || "(none)")}</td></tr>`)
            .join("")}</table>`
        : "";
    const actionTitle = c.verdict === "note" ? "Proposed action" : "Held action";
    const action = c.action ? `<h2>${actionTitle}</h2><pre>${escapeHtml(c.action)}</pre>` : "";
    panel.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<style>
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);padding:12px 20px;}
th{text-align:left;vertical-align:top;padding:4px 16px 4px 0;color:var(--vscode-descriptionForeground);font-weight:600;white-space:nowrap;}
td{padding:4px 16px 4px 0;white-space:pre-wrap;vertical-align:top;}
pre{background:var(--vscode-textCodeBlock-background);padding:10px;overflow:auto;white-space:pre-wrap;font-family:var(--vscode-editor-font-family);}
</style></head><body><h1>${escapeHtml(c.rule || "(no rule)")}</h1><table>${rows}</table>${violations}${action}</body></html>`;
    return panel;
  };

  context.subscriptions.push(
    statusBar,
    vscode.window.registerTreeDataProvider("agenticTeacher.corrections", corrections),
    vscode.window.registerTreeDataProvider("agenticTeacher.profiles", profiles),
    vscode.window.registerTreeDataProvider("agenticTeacher.progress", progress),
    classesView,
    vscode.commands.registerCommand("agenticTeacher.agree", (arg: unknown) => record(arg, "agree")),
    vscode.commands.registerCommand("agenticTeacher.disagree", async (arg: unknown, preset?: unknown) => {
      if (!asCorrection(arg)) return record(arg, "disagree");
      const comment =
        (typeof preset === "string" ? preset : undefined) ??
        (await vscode.window.showInputBox({
          title: "Disagree with the teacher",
          prompt: "Optional: why is this correction wrong? Enter to skip, Escape to cancel.",
        }));
      if (comment === undefined) return undefined;
      return record(arg, "disagree", comment);
    }),
    vscode.commands.registerCommand("agenticTeacher.openWelcome", () =>
      vscode.commands.executeCommand("workbench.action.openWalkthrough", `${context.extension.id}#${WALKTHROUGH_ID}`, false),
    ),
    vscode.commands.registerCommand("agenticTeacher.showCorrection", async (arg?: unknown) => {
      const c = asCorrection(arg) ?? (await pick());
      return c ? show(c) : undefined;
    }),
  );
  registerClassCommands(context, sessions, classes);
  const learnings = registerClassesPage(context, sessions, classes);

  const root = workspaceRoot();
  if (root) {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(teacherDir(root)), "**/*"));
    let timer: NodeJS.Timeout | undefined;
    const soon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(refresh, 150);
    };
    watcher.onDidCreate(soon);
    watcher.onDidChange(soon);
    watcher.onDidDelete(soon);
    context.subscriptions.push(watcher, { dispose: () => timer && clearTimeout(timer) });
  }
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(refresh));

  return { corrections, profiles, progress, classes, classesView, sessions, statusBar, learnings, refresh };
}

export function deactivate(): void {}
