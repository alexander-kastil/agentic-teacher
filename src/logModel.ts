// Pure log model for the agentic-teacher mod. No vscode import: unit-testable with node:test.
import * as fs from "node:fs";
import * as path from "node:path";

export const TEACHER_DIR = ".work/agentic-teacher";
export const LOG_DIR = `${TEACHER_DIR}/log`;
export const FEEDBACK_FILE = "feedback.jsonl";
export const PROGRESS_FILE = "progress.json";

export type Verdict = "agree" | "disagree";

/** One broken rule of a gate entry. `source` is the rule's "Source:" line, "" when unknown. */
export interface Violation {
  rule: string;
  note: string;
  source: string;
}

/** One correction shown in the tree: a gate entry with verdict hold or note, or one note of a review entry. */
export interface Correction {
  session: string;
  entryAt: number;
  kind: "gate" | "review";
  /** Position of the note inside a review entry; always 0 for a gate entry. */
  index: number;
  /** Gate verdict ("hold" or "note"); undefined for review notes. */
  verdict?: "hold" | "note";
  profile: string;
  /** First violation (gate) or the note's rule (review). */
  rule: string;
  note: string;
  source: string;
  path: string | null;
  /** Every violation of a gate entry; a v1 line yields one built from rule and note. Empty for review notes. */
  violations: Violation[];
  /** "direct" or "socratic" when the mod logged it. */
  mode?: string;
  /** "clean" or "suspicious" when a precheck ran; undefined when none ran or the line is v1. */
  precheck?: string;
  /** The proposed action text (gate entries only). */
  action?: string;
}

export interface Session {
  id: string;
  file: string;
  firstAt: number;
  lastAt: number;
  passes: number;
  holds: number;
  /** Review notes plus gate entries with verdict "note". */
  notes: number;
  malformed: number;
  corrections: Correction[];
}

export interface FeedbackLine {
  at: number;
  session: string;
  entryAt: number;
  kind: "gate" | "review";
  index: number;
  profile: string;
  rule: string;
  path: string | null;
  verdict: Verdict;
  comment?: string;
}

export interface ProfileRule {
  heading: string;
  /** Zero-based line of the "## heading" in the file. */
  line: number;
  /** Text of the "Source: <text>" line inside the section, "" when absent. */
  source: string;
}

export interface Profile {
  name: string;
  file: string;
  applies: string[];
  watch: string[];
  gate: string[];
  /** "direct" (default) or "socratic". */
  mode: string;
  hasFrontMatter: boolean;
  rules: ProfileRule[];
}

export interface RuleProgress {
  holds: number;
  passesSinceHold: number;
  mastered: boolean;
}

/** Contents of <profilesDir>/log/progress.json, written by the mod after every gate verdict. */
export interface Progress {
  updatedAt: number;
  masterAfter: number;
  profiles: Record<string, Record<string, RuleProgress>>;
}

const str = (v: unknown): string => (v === undefined || v === null ? "" : String(v));
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number.NaN);
const opt = (v: unknown): string | undefined => (v === undefined || v === null || v === "" ? undefined : String(v));

/** Violations of a gate line: the v2 "violations" array, else one built from the v1 rule and note fields. */
function parseViolations(e: any): Violation[] {
  if (Array.isArray(e.violations)) {
    const list: Violation[] = e.violations
      .filter((v: unknown) => v && typeof v === "object")
      .map((v: any) => ({ rule: str(v.rule), note: str(v.note), source: str(v.source) }));
    if (list.length > 0) return list;
  }
  if (e.rule === undefined && e.note === undefined) return [];
  return [{ rule: str(e.rule), note: str(e.note), source: str(e.source) }];
}

/** Parses the text of one <sessionId>.jsonl file. Malformed or unknown lines are counted and skipped. */
export function parseSession(id: string, text: string, file = ""): Session {
  const s: Session = { id, file, firstAt: Number.POSITIVE_INFINITY, lastAt: 0, passes: 0, holds: 0, notes: 0, malformed: 0, corrections: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      s.malformed++;
      continue;
    }
    const at = num(e?.at);
    if (!e || typeof e !== "object" || Number.isNaN(at)) {
      s.malformed++;
      continue;
    }
    if (e.kind === "gate") {
      if (e.verdict === "pass") s.passes++;
      else if (e.verdict === "hold" || e.verdict === "note") {
        if (e.verdict === "hold") s.holds++;
        else s.notes++;
        const violations = parseViolations(e);
        const first = violations[0] ?? { rule: str(e.rule), note: str(e.note), source: str(e.source) };
        s.corrections.push({
          session: id,
          entryAt: at,
          kind: "gate",
          index: 0,
          verdict: e.verdict,
          profile: str(e.profile),
          rule: first.rule,
          note: first.note,
          source: first.source,
          path: str(e.path) || null,
          violations,
          mode: opt(e.mode),
          precheck: opt(e.precheck),
          action: e.action === undefined ? undefined : str(e.action),
        });
      } else {
        s.malformed++;
        continue;
      }
    } else if (e.kind === "review") {
      const notes: any[] = Array.isArray(e.notes) ? e.notes : [];
      notes.forEach((n, index) => {
        if (!n || typeof n !== "object") return;
        s.notes++;
        s.corrections.push({
          session: id,
          entryAt: at,
          kind: "review",
          index,
          profile: str(n.profile),
          rule: str(n.rule),
          note: str(n.note),
          source: str(n.source),
          path: str(n.path) || null,
          violations: [],
        });
      });
    } else {
      s.malformed++;
      continue;
    }
    s.firstAt = Math.min(s.firstAt, at);
    s.lastAt = Math.max(s.lastAt, at);
  }
  if (!Number.isFinite(s.firstAt)) s.firstAt = 0;
  s.corrections.sort((a, b) => b.entryAt - a.entryAt || a.index - b.index);
  return s;
}

/** Newest session first (by last entry time, then id). */
export function sortSessions(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => b.lastAt - a.lastAt || a.id.localeCompare(b.id));
}

/** Reads every <sessionId>.jsonl in the log folder except feedback.jsonl. Missing folder yields []. */
export function readSessions(logDir: string): Session[] {
  let names: string[];
  try {
    names = fs.readdirSync(logDir);
  } catch {
    return [];
  }
  const sessions: Session[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl") || name.toLowerCase() === FEEDBACK_FILE) continue;
    const file = path.join(logDir, name);
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    sessions.push(parseSession(name.slice(0, -".jsonl".length), text, file));
  }
  return sortSessions(sessions);
}

export function totals(sessions: Session[]): { holds: number; notes: number; passes: number } {
  return sessions.reduce((t, s) => ({ holds: t.holds + s.holds, notes: t.notes + s.notes, passes: t.passes + s.passes }), { holds: 0, notes: 0, passes: 0 });
}

export function correctionKey(c: Pick<Correction, "session" | "entryAt" | "kind" | "index">): string {
  return `${c.session}|${c.entryAt}|${c.kind}|${c.index}`;
}

export function buildFeedback(c: Correction, verdict: Verdict, comment?: string, at = Date.now()): FeedbackLine {
  const line: FeedbackLine = {
    at,
    session: c.session,
    entryAt: c.entryAt,
    kind: c.kind,
    index: c.index,
    profile: c.profile,
    rule: c.rule,
    path: c.path,
    verdict,
  };
  const text = comment?.trim();
  if (text) line.comment = text;
  return line;
}

/** Appends one feedback line to <logDir>/feedback.jsonl, creating the folder when needed. */
export function appendFeedback(logDir: string, line: FeedbackLine): string {
  fs.mkdirSync(logDir, { recursive: true });
  const file = path.join(logDir, FEEDBACK_FILE);
  let prefix = "";
  try {
    const prior = fs.readFileSync(file, "utf8");
    if (prior.length > 0 && !prior.endsWith("\n")) prefix = "\n";
  } catch {}
  fs.appendFileSync(file, `${prefix}${JSON.stringify(line)}\n`, "utf8");
  return file;
}

/** Latest verdict per correction key; later lines win. Malformed lines are skipped. */
export function parseFeedback(text: string): Map<string, FeedbackLine> {
  const map = new Map<string, FeedbackLine>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    try {
      const f = JSON.parse(line);
      if (!f || (f.verdict !== "agree" && f.verdict !== "disagree") || typeof f.session !== "string" || Number.isNaN(num(f.entryAt))) continue;
      const kind = f.kind === "review" ? "review" : "gate";
      const index = Number.isInteger(f.index) ? f.index : 0;
      map.set(correctionKey({ session: f.session, entryAt: f.entryAt, kind, index }), { ...f, kind, index });
    } catch {}
  }
  return map;
}

export function readFeedback(logDir: string): Map<string, FeedbackLine> {
  try {
    return parseFeedback(fs.readFileSync(path.join(logDir, FEEDBACK_FILE), "utf8"));
  } catch {
    return new Map();
  }
}

/** Parses a profile file: front matter (name, applies, watch, gate, mode) and its "## rule" headings with their "Source:" lines. */
export function parseProfile(text: string, file: string): Profile {
  const fallback = path.basename(file).replace(/\.md$/i, "");
  const lines = text.split(/\r?\n/);
  const meta: Record<string, string> = {};
  let bodyStart = 0;
  let hasFrontMatter = false;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) {
      hasFrontMatter = true;
      bodyStart = end + 1;
      for (const l of lines.slice(1, end)) {
        const kv = /^([A-Za-z]+):\s*(.*)$/.exec(l.trim());
        if (kv) meta[kv[1]] = kv[2].trim();
      }
    }
  }
  const unquote = (v: string) => v.trim().replace(/^["']|["']$/g, "");
  const list = (v: string | undefined) =>
    String(v ?? "").replace(/^\[|\]$/g, "").split(",").map(unquote).filter(Boolean);
  const rules: ProfileRule[] = [];
  for (let i = bodyStart; i < lines.length; i++) {
    const m = /^##\s+(.+?)\s*#*\s*$/.exec(lines[i]);
    if (m && !lines[i].startsWith("###")) {
      rules.push({ heading: m[1], line: i, source: "" });
      continue;
    }
    const current = rules[rules.length - 1];
    const src = /^\s*Source:\s*(.*?)\s*$/.exec(lines[i]);
    if (src && current && current.source === "") current.source = src[1];
  }
  return {
    name: meta.name || fallback,
    file,
    applies: list(meta.applies),
    watch: list(meta.watch),
    gate: list(meta.gate),
    mode: unquote(meta.mode ?? "") || "direct",
    hasFrontMatter,
    rules,
  };
}

/** Profile files the mod would load: *.md in the teacher folder, README.md and *.draft.md excluded. */
export function readProfiles(teacherDir: string): Profile[] {
  let names: string[];
  try {
    names = fs.readdirSync(teacherDir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
  } catch {
    return [];
  }
  return names
    .filter((n) => {
      const lower = n.toLowerCase();
      return lower.endsWith(".md") && lower !== "readme.md" && !lower.endsWith(".draft.md");
    })
    .sort()
    .map((n) => {
      const file = path.join(teacherDir, n);
      try {
        return parseProfile(fs.readFileSync(file, "utf8"), file);
      } catch {
        return null;
      }
    })
    .filter((p): p is Profile => p !== null);
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/** Parses progress.json. Returns null when the text is not a JSON object; malformed rule entries are skipped. */
export function parseProgress(text: string): Progress | null {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const profiles: Progress["profiles"] = {};
  const src = raw.profiles && typeof raw.profiles === "object" && !Array.isArray(raw.profiles) ? raw.profiles : {};
  for (const [profile, rules] of Object.entries<any>(src)) {
    if (!rules || typeof rules !== "object" || Array.isArray(rules)) continue;
    const out: Record<string, RuleProgress> = {};
    for (const [rule, r] of Object.entries<any>(rules)) {
      if (!r || typeof r !== "object") continue;
      out[rule] = { holds: count(r.holds), passesSinceHold: count(r.passesSinceHold), mastered: r.mastered === true };
    }
    profiles[profile] = out;
  }
  const masterAfter = num(raw.masterAfter);
  return { updatedAt: count(raw.updatedAt), masterAfter: Number.isNaN(masterAfter) ? 3 : masterAfter, profiles };
}

/** Reads <logDir>/progress.json; null when missing or unreadable. */
export function readProgress(logDir: string): Progress | null {
  try {
    return parseProgress(fs.readFileSync(path.join(logDir, PROGRESS_FILE), "utf8"));
  } catch {
    return null;
  }
}

/** Human label of a correction's kind. */
export function correctionKindLabel(c: Correction): string {
  if (c.kind === "review") return "review note";
  return c.verdict === "note" ? "gate note" : "gate hold";
}

/** Markdown-free plain fields for the correction view, kept pure for testing. */
export function correctionFields(c: Correction): Array<[string, string]> {
  const fields: Array<[string, string]> = [
    ["Rule", c.rule || "(no rule)"],
    ["Note", c.note || "(no note)"],
    ["Source", c.source || "(none)"],
    ["Profile", c.profile || "(none)"],
    ["Path", c.path ?? "(none)"],
    ["Kind", correctionKindLabel(c)],
  ];
  if (c.kind === "gate") {
    fields.push(["Mode", c.mode || "(not logged)"]);
    fields.push(["Precheck", c.precheck || "(none)"]);
  }
  fields.push(["Session", c.session], ["At", new Date(c.entryAt).toISOString()]);
  return fields;
}

/** Plain multi-line text listing every violation with its Source, for tooltips. */
export function violationsText(c: Correction): string {
  const list = c.violations.length ? c.violations : [{ rule: c.rule, note: c.note, source: c.source }];
  return list
    .map((v, i) => `${list.length > 1 ? `${i + 1}. ` : ""}${v.rule || "(no rule)"}: ${v.note || "(no note)"}${v.source ? `\n   Source: ${v.source}` : ""}`)
    .join("\n");
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
