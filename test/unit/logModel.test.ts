import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  appendFeedback,
  buildFeedback,
  correctionFields,
  correctionKey,
  escapeHtml,
  correctionKindLabel,
  parseFeedback,
  parseProfile,
  parseProgress,
  parseSession,
  readFeedback,
  readProfiles,
  readProgress,
  readSessions,
  totals,
  violationsText,
} from "../../src/logModel";

const fixtureTeacher = path.join(__dirname, "..", "..", "..", "test", "fixtures", "workspace", ".work", "agentic-teacher");
const fixtureLog = path.join(fixtureTeacher, "log");

describe("parseSession", () => {
  it("still parses a v1 log: hold without violations, mode or precheck", () => {
    const s = parseSession("sess-old", fs.readFileSync(path.join(fixtureLog, "sess-old.jsonl"), "utf8"));
    assert.equal(s.passes, 1);
    assert.equal(s.holds, 1);
    assert.equal(s.notes, 0);
    assert.equal(s.malformed, 1);
    assert.equal(s.corrections.length, 1);
    const c = s.corrections[0];
    assert.equal(c.kind, "gate");
    assert.equal(c.rule, "No any types");
    assert.equal(c.path, "src/app.ts");
    assert.match(c.action ?? "", /function f\(x: any\)/);
    assert.equal(c.verdict, "hold");
    assert.deepEqual(c.violations, [{ rule: "No any types", note: "The edit declares a parameter as any. Give it an explicit type.", source: "" }]);
    assert.equal(c.source, "");
    assert.equal(c.mode, undefined);
    assert.equal(c.precheck, undefined);
  });

  it("expands review notes with their index and orders newest first", () => {
    const s = parseSession("sess-new", fs.readFileSync(path.join(fixtureLog, "sess-new.jsonl"), "utf8"));
    assert.equal(s.passes, 2);
    assert.equal(s.holds, 1);
    assert.equal(s.notes, 3, "two review notes plus one gate note");
    assert.equal(s.malformed, 2);
    assert.deepEqual(
      s.corrections.map((c) => [c.kind, c.verdict, c.index, c.rule]),
      [
        ["gate", "hold", 0, "No any types"],
        ["gate", "note", 0, "Small functions"],
        ["review", undefined, 0, "Tests assert behavior"],
        ["review", undefined, 1, "Small functions"],
      ],
    );
    assert.equal(s.corrections[2].path, null);
    assert.equal(s.corrections[2].source, "Kent Beck, Test-Driven Development by Example");
    assert.equal(s.firstAt, 1759826400000);
    assert.equal(s.lastAt, 1759826580000);
  });

  it("reads every v2 violation with its source, the mode and the precheck", () => {
    const s = parseSession("sess-new", fs.readFileSync(path.join(fixtureLog, "sess-new.jsonl"), "utf8"));
    const hold = s.corrections[0];
    assert.deepEqual(hold.violations, [
      { rule: "No any types", note: "Return type any hides the shape. Declare an interface.", source: "TypeScript handbook, Everyday Types" },
      { rule: "Descriptive names", note: "load() does not say what it loads.", source: "Clean Code, chapter 2" },
    ]);
    assert.equal(hold.source, "TypeScript handbook, Everyday Types");
    assert.equal(hold.mode, "socratic");
    assert.equal(hold.precheck, "suspicious");
    const note = s.corrections[1];
    assert.equal(note.verdict, "note");
    assert.equal(note.violations.length, 1);
    assert.match(note.action ?? "", /parse\(text: string\)/);
  });

  it("falls back to rule and note when violations is empty, and keeps precheck null as undefined", () => {
    const s = parseSession("v", '{"at":1,"kind":"gate","verdict":"hold","rule":"R","note":"N","source":"S","violations":[],"precheck":null}\n');
    assert.deepEqual(s.corrections[0].violations, [{ rule: "R", note: "N", source: "S" }]);
    assert.equal(s.corrections[0].precheck, undefined);
  });

  it("tolerates empty text, CRLF and garbage", () => {
    const s = parseSession("x", '\r\n{"at":1,"kind":"gate","verdict":"hold","rule":"R"}\r\n[1,2]\r\nnull\r\n{"at":2,"kind":"other"}\r\n');
    assert.equal(s.holds, 1);
    assert.equal(s.malformed, 3);
    assert.equal(s.corrections[0].profile, "");
    assert.equal(s.corrections[0].path, null);
    assert.equal(parseSession("e", "").corrections.length, 0);
  });
});

describe("readSessions grouping", () => {
  it("reads one session per jsonl, newest first, ignoring feedback.jsonl", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teacher-"));
    for (const f of fs.readdirSync(fixtureLog)) fs.copyFileSync(path.join(fixtureLog, f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "feedback.jsonl"), '{"verdict":"agree"}\n');
    fs.writeFileSync(path.join(dir, "notes.txt"), "ignored");
    const sessions = readSessions(dir);
    assert.deepEqual(sessions.map((s) => s.id), ["sess-new", "sess-old"]);
    assert.deepEqual(totals(sessions), { holds: 2, notes: 3, passes: 3 });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("returns [] for a missing folder", () => {
    assert.deepEqual(readSessions(path.join(os.tmpdir(), "does-not-exist-teacher")), []);
  });
});

describe("feedback", () => {
  const sessions = readSessions(fixtureLog);
  const hold = sessions[0].corrections[0];
  const note = sessions[0].corrections[3];

  it("builds the documented shape, comment only when given", () => {
    const line = buildFeedback(note, "disagree", "  the function is a table of data  ", 42);
    assert.deepEqual(line, {
      at: 42,
      session: "sess-new",
      entryAt: 1759826520000,
      kind: "review",
      index: 1,
      profile: "clean-code",
      rule: "Small functions",
      path: null,
      verdict: "disagree",
      comment: "the function is a table of data",
    });
    assert.equal("comment" in buildFeedback(hold, "agree", "   ", 1), false);
  });

  it("appends lines to feedback.jsonl and the latest verdict wins", () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "teacher-")), "log");
    const file = appendFeedback(dir, buildFeedback(hold, "agree", undefined, 1));
    appendFeedback(dir, buildFeedback(note, "agree", undefined, 2));
    appendFeedback(dir, buildFeedback(hold, "disagree", "fine here", 3));
    const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
    assert.equal(lines.length, 3);
    assert.equal(path.basename(file), "feedback.jsonl");
    const map = readFeedback(dir);
    assert.equal(map.size, 2);
    assert.equal(map.get(correctionKey(hold))?.verdict, "disagree");
    assert.equal(map.get(correctionKey(hold))?.comment, "fine here");
    assert.equal(map.get(correctionKey(note))?.verdict, "agree");
  });

  it("repairs a missing trailing newline before appending", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teacher-"));
    fs.writeFileSync(path.join(dir, "feedback.jsonl"), JSON.stringify(buildFeedback(hold, "agree", undefined, 1)));
    appendFeedback(dir, buildFeedback(note, "disagree", undefined, 2));
    assert.equal(readFeedback(dir).size, 2);
  });

  it("skips malformed feedback lines", () => {
    const map = parseFeedback('nope\n{"verdict":"maybe","session":"s","entryAt":1}\n{"verdict":"agree","session":"s","entryAt":5}\n');
    assert.equal(map.size, 1);
    assert.equal(map.get("s|5|gate|0")?.verdict, "agree");
  });
});

describe("profiles", () => {
  it("parses front matter, mode, rule headings with line numbers and their Source lines", () => {
    const p = parseProfile(fs.readFileSync(path.join(fixtureTeacher, "clean-code.md"), "utf8"), "clean-code.md");
    assert.equal(p.name, "clean-code");
    assert.deepEqual(p.applies, ["src/**/*.ts"]);
    assert.deepEqual(p.gate, ["edit"]);
    assert.equal(p.mode, "socratic");
    assert.deepEqual(p.rules, [
      { heading: "No any types", line: 8, source: "TypeScript handbook, Everyday Types" },
      { heading: "Small functions", line: 13, source: "Clean Code, chapter 3" },
      { heading: "Descriptive names", line: 18, source: "Clean Code, chapter 2" },
    ]);
  });

  it("defaults mode to direct and source to empty", () => {
    const p = parseProfile(fs.readFileSync(path.join(fixtureTeacher, "testing.md"), "utf8"), "testing.md");
    assert.equal(p.mode, "direct");
    assert.equal(parseProfile("## A\nno source here\n", "a.md").rules[0].source, "");
  });

  it("falls back to the file name without front matter and ignores ### headings", () => {
    const p = parseProfile("## A\n### not a rule\n## B\n", "/x/plain.md");
    assert.equal(p.name, "plain");
    assert.equal(p.hasFrontMatter, false);
    assert.deepEqual(p.rules.map((r) => r.heading), ["A", "B"]);
  });

  it("lists profile files and skips README.md and *.draft.md", () => {
    assert.deepEqual(readProfiles(fixtureTeacher).map((p) => p.name), ["clean-code", "testing"]);
  });
});

describe("view helpers", () => {
  it("escapes html and lists correction fields", () => {
    assert.equal(escapeHtml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
    const [hold, gateNote, review] = readSessions(fixtureLog)[0].corrections;
    assert.deepEqual(correctionFields(review).slice(0, 6), [
      ["Rule", "Tests assert behavior"],
      ["Note", "The new test only calls the function and asserts nothing."],
      ["Source", "Kent Beck, Test-Driven Development by Example"],
      ["Profile", "testing"],
      ["Path", "(none)"],
      ["Kind", "review note"],
    ]);
    const holdFields = new Map(correctionFields(hold));
    assert.equal(holdFields.get("Mode"), "socratic");
    assert.equal(holdFields.get("Precheck"), "suspicious");
    assert.equal(correctionKindLabel(gateNote), "gate note");
    assert.equal(correctionKindLabel(hold), "gate hold");
  });

  it("lists every violation with its source for the tooltip", () => {
    const hold = readSessions(fixtureLog)[0].corrections[0];
    assert.equal(
      violationsText(hold),
      "1. No any types: Return type any hides the shape. Declare an interface.\n   Source: TypeScript handbook, Everyday Types\n" +
        "2. Descriptive names: load() does not say what it loads.\n   Source: Clean Code, chapter 2",
    );
  });
});

describe("progress", () => {
  it("reads progress.json from the log folder", () => {
    const p = readProgress(fixtureLog);
    assert.ok(p);
    assert.equal(p.masterAfter, 3);
    assert.deepEqual(Object.keys(p.profiles), ["clean-code", "testing"]);
    assert.deepEqual(p.profiles["clean-code"]["Small functions"], { holds: 1, passesSinceHold: 3, mastered: true });
    assert.deepEqual(p.profiles["clean-code"]["No any types"], { holds: 3, passesSinceHold: 0, mastered: false });
  });

  it("returns null for missing or non-object files and skips bad entries", () => {
    assert.equal(readProgress(path.join(os.tmpdir(), "does-not-exist-teacher")), null);
    assert.equal(parseProgress("not json"), null);
    assert.equal(parseProgress("[1]"), null);
    const p = parseProgress('{"profiles":{"a":{"r":{"holds":"x","mastered":1},"bad":null},"b":7}}');
    assert.deepEqual(p, { updatedAt: 0, masterAfter: 3, profiles: { a: { r: { holds: 0, passesSinceHold: 0, mastered: false } } } });
  });
});
