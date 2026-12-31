import { describe, expect, mock, test } from "claude-code/testing";
import { globToRegex, parseProfile, relative, route } from "../hooks/agentic-teacher.mjs";

const ROOT = "D:/repo";
const DIR = `${ROOT}/.work/agentic-teacher`;

const GATED = `---
name: angular
applies: [src/**/*.ts, "apps/*/src/**"]
watch: [edit, bash]
gate: [edit]
---
## Signals
Use signal() for component state, never a plain field.
`;

const WATCHED = `---
name: dotnet
applies: [api/**/*.cs]
watch: [edit]
---
## Async
Never block on .Result.
`;

const TWO_RULES = `---
name: angular
applies: [src/**/*.ts]
watch: [edit]
gate: [edit]
mode: socratic
---
## Signals
Use signal() for component state, never a plain field.
Source: Angular style guide, state

## Inject
Use inject(), never constructor parameters.
Source: Team decision 2026-09
`;

const DIRECT_TWO = TWO_RULES.replace("mode: socratic\n", "");

type Answer = string | null;

function harness(on: any, files: Record<string, string> = {}, answers: Answer[] = [], pre: Answer[] = []) {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 6, 9, 0) });
  const store = new Map<string, unknown>();
  on("store.get", (_: any, e: any) => ({ value: store.get(e.key) }));
  on("store.set", (_: any, e: any) => {
    store.set(e.key, JSON.parse(JSON.stringify(e.value)));
    return { value: undefined };
  });
  const fs = new Map<string, string>(Object.entries(files));
  const mtimes = new Map<string, number>();
  let tick = 1;
  const asked: { system: string; prompt: string; model: string }[] = [];
  const preAsked: { system: string; prompt: string; model: string }[] = [];
  const toasts: string[] = [];
  const seen = { prompts: [] as any[], tools: 0 };
  on("session.start", (_: any, e: any) => ({ cwd: e.cwd }));
  on("prompt.submit", (_: any, e: any) => {
    seen.prompts.push(e);
    return { text: e.text };
  });
  on("turn.complete", () => ({ text: "" }));
  on("session.root", () => ({ value: ROOT }));
  on("session.id", () => ({ value: "s1" }));
  // The engine hands fs paths in the platform's form (backslashes on Windows, ROOT resolved against the cwd on macOS and Linux); the map keys use "/".
  const norm = (p: string) => {
    const s = String(p).replace(/\\/g, "/");
    return s.slice(Math.max(0, s.indexOf(ROOT)));
  };
  on("fs.exists", (_: any, e: any) => {
    const p = norm(e.path);
    return { value: fs.has(p) || [...fs.keys()].some((k) => k.startsWith(`${p}/`)) };
  });
  on("fs.stat", (_: any, e: any) => {
    const p = norm(e.path);
    if (!fs.has(p)) return { deny: `ENOENT ${p}` };
    return { value: { kind: "file", size: fs.get(p)!.length, mtimeMs: mtimes.get(p) ?? 0, isLink: false } };
  });
  on("fs.list", (_: any, e: any) => {
    const p = norm(e.path);
    const names = new Map<string, "file" | "dir">();
    for (const k of fs.keys()) {
      if (!k.startsWith(`${p}/`)) continue;
      const rest = k.slice(p.length + 1);
      const slash = rest.indexOf("/");
      names.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? "file" : "dir");
    }
    return { value: [...names].map(([name, kind]) => ({ name, kind })) };
  });
  on("fs.read", (_: any, e: any) => {
    const p = norm(e.path);
    if (!fs.has(p)) return { deny: `ENOENT ${p}` };
    return { value: fs.get(p) };
  });
  on("fs.write", (_: any, e: any) => {
    const p = norm(e.path);
    fs.set(p, e.text);
    mtimes.set(p, tick++);
    return { value: undefined };
  });
  on("model.complete", (_: any, e: any) => {
    const isPre = e.model === "haiku";
    (isPre ? preAsked : asked).push({ system: e.system, prompt: e.prompt, model: e.model });
    const queue = isPre ? pre : answers;
    const text = queue.length > 0 ? queue.shift() : isPre ? "suspicious" : '{"verdict":"pass"}';
    if (text === null) return { value: { isAnswered: false, reason: "api-error", status: 500, usage: usage() } };
    return { value: { isAnswered: true, text, usage: usage() } };
  });
  on("ui.toast", (_: any, e: any) => {
    toasts.push(String(e.text ?? e.message ?? JSON.stringify(e)));
    return { value: undefined };
  });
  for (const tool of ["Edit", "Write", "Read", "Bash"]) {
    on("tool.call", { tool }, () => {
      seen.tools += 1;
      return { result: { ok: true } };
    });
  }
  return { clock, fs, store, asked, preAsked, toasts, seen };
}

function usage() {
  return { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
}

async function start($: any) {
  await $.session.start({ surface: "terminal", isInteractive: true, cwd: ROOT } as any);
}

async function prompt($: any, text: string) {
  await $.prompt.submit({ text, wait: false, origin: { kind: "composer" } } as any);
}

async function done($: any) {
  await $.turn.complete({ reason: "answer", answer: "ok", durationMs: 1, isAborted: false, turnId: "t" } as any);
}

async function edit($: any, path: string): Promise<any> {
  return $.tool.call({ tool: "Edit", file_path: path, old_string: "a", new_string: "b" } as any);
}

function log(h: { fs: Map<string, string> }) {
  const text = h.fs.get(`${DIR}/log/s1.jsonl`) ?? "";
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

const HOLD = '{"verdict":"hold","rule":"Signals","note":"count is a plain field; make it signal(0)."}';

describe("agentic-teacher", () => {
  test("parseProfile reads the front matter contract", () => {
    const p = parseProfile(GATED, "fallback")!;
    expect(p.name).toBe("angular");
    expect(p.applies).toEqual(["src/**/*.ts", "apps/*/src/**"]);
    expect(p.watch).toEqual(["edit", "bash"]);
    expect(p.gate).toEqual(["edit"]);
    expect(p.rules).toBe("## Signals\nUse signal() for component state, never a plain field.");
    expect(p.patterns).toHaveLength(2);
    expect(p.mode).toBe("direct");
    expect(p.sections).toEqual([{ rule: "Signals", source: "" }]);

    const sourced = parseProfile(TWO_RULES, "f")!;
    expect(sourced.mode).toBe("socratic");
    expect(sourced.sections).toEqual([
      { rule: "Signals", source: "Angular style guide, state" },
      { rule: "Inject", source: "Team decision 2026-09" },
    ]);

    const bare = parseProfile("---\napplies: []\n---\nbody", "plain")!;
    expect(bare.name).toBe("plain");
    expect(bare.applies).toEqual([]);
    expect(bare.watch).toEqual(["prompt", "edit"]);
    expect(bare.gate).toEqual([]);

    const crlf = parseProfile("---\r\nname: x\r\ngate: edit\r\n---\r\nrule", "f")!;
    expect(crlf.name).toBe("x");
    expect(crlf.gate).toEqual(["edit"]);

    expect(parseProfile("no front matter here", "f")).toBeNull();
  });

  test("globToRegex and relative route a path to the right profile", () => {
    expect(globToRegex("src/**/*.ts").test("src/app/a.ts")).toBe(true);
    expect(globToRegex("src/**/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegex("src/**/*.ts").test("src/a.html")).toBe(false);
    expect(globToRegex("apps/*/src/**").test("apps/shop/src/x/y.ts")).toBe(true);
    expect(globToRegex("apps/*/src/**").test("apps/a/b/src/y.ts")).toBe(false);
    expect(globToRegex("api/?.cs").test("API/x.cs")).toBe(true);

    expect(relative("D:\\repo\\src\\app\\a.ts", "D:/repo")).toBe("src/app/a.ts");
    expect(relative("d:/REPO/src/a.ts", "D:\\repo\\")).toBe("src/a.ts");
    expect(relative("./src/a.ts", "D:/repo")).toBe("src/a.ts");
    expect(relative("E:/other/a.ts", "D:/repo")).toBe("E:/other/a.ts");

    const list = [parseProfile(GATED, "a")!, parseProfile(WATCHED, "b")!];
    const names = (paths: string[], kind = "edit") => route(list, { kind, paths, text: "" }).map((p: any) => p.name);
    expect(names([relative("D:/repo/src/app/a.ts", ROOT)])).toEqual(["angular"]);
    expect(names([relative("D:/repo/api/Orders/Svc.cs", ROOT)])).toEqual(["dotnet"]);
    expect(names([relative("D:/repo/readme.md", ROOT)])).toEqual([]);
    expect(names(["src/app/a.ts"], "read")).toEqual([]);
  });

  test("a gated edit the teacher holds is denied with the note", async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.md`]: GATED }, [HOLD]);
    await start($);
    await prompt($, "add a counter to the header");
    const r = await edit($, `${ROOT}/src/app/header.ts`);
    expect(r.deny).toContain("agentic-teacher held this change (profile angular, rule \"Signals\")");
    expect(r.deny).toContain("count is a plain field; make it signal(0).");
    expect(h.seen.tools).toBe(0);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0].system).toContain("Use signal() for component state");
    expect(h.asked[0].prompt).toContain("> add a counter to the header");
    expect(h.asked[0].prompt).toContain("EDIT src/app/header.ts");
    await h.clock.settle();
    expect(h.toasts.join(" ")).toContain("teacher held src/app/header.ts");
  });

  test("after maxHolds holds on one file the edit passes and the note rides the tool result", async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.md`]: GATED }, [HOLD, HOLD, HOLD, HOLD]);
    await start($);
    await prompt($, "add a counter");
    for (let i = 0; i < 3; i++) {
      const r = await edit($, `${ROOT}/src/app/header.ts`);
      expect(r.deny).toBeDefined();
    }
    expect(h.seen.tools).toBe(0);
    const r = await edit($, `${ROOT}/src/app/header.ts`);
    expect(r.deny).toBeUndefined();
    expect(h.seen.tools).toBe(1);
    expect(r.context).toHaveLength(1);
    expect(r.context[0]).toContain("agentic-teacher notes.");
    expect(r.context[0]).toContain("- (angular, Signals, src/app/header.ts) count is a plain field; make it signal(0).");
    const next = await edit($, `${ROOT}/src/app/footer.ts`);
    expect(next.context ?? []).toHaveLength(0);
  });

  test("a pass verdict lets the edit through", async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.md`]: GATED }, ['{"verdict":"pass","rule":"","note":""}']);
    await start($);
    await prompt($, "add a counter");
    const r = await edit($, `${ROOT}/src/app/header.ts`);
    expect(r.deny).toBeUndefined();
    expect(r.result).toEqual({ ok: true });
    expect(h.seen.tools).toBe(1);
  });

  test("review at turn.complete queues notes that ride the next user prompt", async ($, on) => {
    const review = '{"notes":[{"profile":"dotnet","rule":"Async","note":"Svc.cs blocks on .Result; await it."}]}';
    const h = harness(on, { [`${DIR}/dotnet.md`]: WATCHED, [`${DIR}/README.md`]: "not a profile" }, [review]);
    await start($);
    await prompt($, "load orders");
    const r = await edit($, `${ROOT}/api/Orders/Svc.cs`);
    expect(r.deny).toBeUndefined();
    expect(r.context ?? []).toHaveLength(0);
    expect(h.asked).toHaveLength(0);
    await done($);
    expect(h.asked).toHaveLength(1);
    expect(h.asked[0].prompt).toContain("ACTIONS SINCE THE LAST REVIEW");
    expect(h.asked[0].prompt).toContain("[1] (dotnet) EDIT api/Orders/Svc.cs");
    await prompt($, "next step");
    const last = h.seen.prompts[h.seen.prompts.length - 1];
    expect(last.context).toHaveLength(1);
    expect(last.context[0]).toContain("- (dotnet, Async) Svc.cs blocks on .Result; await it.");
    await prompt($, "and another");
    expect(h.seen.prompts[h.seen.prompts.length - 1].context ?? []).toHaveLength(0);
  });

  test("hold, pass and review decisions are logged to <profilesDir>/log/<session id>.jsonl", async ($, on) => {
    const review = '{"notes":[{"profile":"dotnet","rule":"Async","note":"Svc.cs blocks on .Result; await it."}]}';
    const h = harness(on, { [`${DIR}/angular.md`]: GATED, [`${DIR}/dotnet.md`]: WATCHED }, [HOLD, '{"verdict":"pass"}', review]);
    await start($);
    await prompt($, "add a counter");
    expect((await edit($, `${ROOT}/src/app/header.ts`)).deny).toBeDefined();
    expect((await edit($, `${ROOT}/src/app/header.ts`)).deny).toBeUndefined();
    await edit($, `${ROOT}/api/Orders/Svc.cs`);
    await done($);
    const entries = log(h);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      kind: "gate",
      profile: "angular",
      path: "src/app/header.ts",
      verdict: "hold",
      precheck: "suspicious",
      rule: "Signals",
      note: "count is a plain field; make it signal(0).",
      source: "",
      violations: [{ rule: "Signals", note: "count is a plain field; make it signal(0).", source: "" }],
      mode: "direct",
    });
    expect(entries[0].action).toContain("EDIT src/app/header.ts");
    expect(entries[1]).toMatchObject({ kind: "gate", profile: "angular", path: "src/app/header.ts", verdict: "pass", precheck: "suspicious" });
    expect(entries[2]).toMatchObject({ kind: "review", events: 3, notes: [{ profile: "dotnet", rule: "Async", source: "", path: null }] });
    expect(entries.every((x) => typeof x.at === "number")).toBe(true);
  });

  test("README.md and .draft.md files are not loaded as profiles", async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.draft.md`]: GATED, [`${DIR}/README.md`]: GATED }, [HOLD]);
    await start($);
    await prompt($, "add a counter");
    const r = await edit($, `${ROOT}/src/app/header.ts`);
    expect(r.deny).toBeUndefined();
    expect(h.asked).toHaveLength(0);
    expect(h.preAsked).toHaveLength(0);
  });

  test("a clean precheck passes the edit without the main model", async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.md`]: TWO_RULES }, [HOLD], ["clean"]);
    await start($);
    await prompt($, "add a counter");
    const r = await edit($, `${ROOT}/src/app/header.ts`);
    expect(r.deny).toBeUndefined();
    expect(h.seen.tools).toBe(1);
    expect(h.preAsked).toHaveLength(1);
    expect(h.preAsked[0].system).toContain("## Signals\nUse signal()");
    expect(h.preAsked[0].system).toContain('"clean"');
    expect(h.preAsked[0].prompt).toContain("EDIT src/app/header.ts");
    expect(h.asked).toHaveLength(0);
    expect(log(h)[0]).toMatchObject({ kind: "gate", verdict: "pass", precheck: "clean" });
  });

  test("an empty precheckModel disables the precheck", { options: { precheckModel: "" } }, async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.md`]: GATED }, ['{"verdict":"pass"}']);
    await start($);
    await prompt($, "add a counter");
    await edit($, `${ROOT}/src/app/header.ts`);
    expect(h.preAsked).toHaveLength(0);
    expect(h.asked).toHaveLength(1);
    expect(log(h)[0]).toMatchObject({ verdict: "pass", precheck: null });
  });

  test("a hold with several violations lists every one with its Source", async ($, on) => {
    const two = JSON.stringify({
      verdict: "hold",
      violations: [
        { rule: "Signals", note: "count is a plain field." },
        { rule: "Inject", note: "HttpClient comes in through the constructor." },
      ],
    });
    const h = harness(on, { [`${DIR}/angular.md`]: DIRECT_TWO }, [two]);
    await start($);
    await prompt($, "add a counter");
    const r = await edit($, `${ROOT}/src/app/header.ts`);
    expect(r.deny).toContain('agentic-teacher held this change (profile angular, rules "Signals", "Inject")');
    expect(r.deny).toContain('- "Signals": count is a plain field. (Source: Angular style guide, state)');
    expect(r.deny).toContain('- "Inject": HttpClient comes in through the constructor. (Source: Team decision 2026-09)');
    expect(r.deny).toContain("Rewrite it following the rules");
    const entry = log(h)[0];
    expect(entry).toMatchObject({ verdict: "hold", rule: "Signals", source: "Angular style guide, state", mode: "direct" });
    expect(entry.violations).toEqual([
      { rule: "Signals", note: "count is a plain field.", source: "Angular style guide, state" },
      { rule: "Inject", note: "HttpClient comes in through the constructor.", source: "Team decision 2026-09" },
    ]);
  });

  test("socratic mode names the rules with Source and asks for the reason first", async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.md`]: TWO_RULES }, ['{"verdict":"hold","violations":[{"rule":"Signals","note":"count is a plain field."}]}']);
    await start($);
    await prompt($, "add a counter");
    const r = await edit($, `${ROOT}/src/app/header.ts`);
    expect(r.deny).toContain('rule "Signals"');
    expect(r.deny).toContain('- "Signals" (Source: Angular style guide, state)');
    expect(r.deny).toContain("first state in one sentence for each rule why your change is wrong, then rewrite it");
    expect(r.deny).not.toContain("count is a plain field.");
    expect(log(h)[0].mode).toBe("socratic");
  });

  test("userConfig mode socratic forces socratic on a direct profile", { options: { mode: "socratic" } }, async ($, on) => {
    harness(on, { [`${DIR}/angular.md`]: DIRECT_TWO }, ['{"verdict":"hold","violations":[{"rule":"Inject","note":"constructor injection."}]}']);
    await start($);
    await prompt($, "add a counter");
    const r = await edit($, `${ROOT}/src/app/header.ts`);
    expect(r.deny).toContain('- "Inject" (Source: Team decision 2026-09)');
    expect(r.deny).toContain("first state in one sentence");
  });

  test("progress.json and the store track holds and passes per rule", async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.md`]: GATED }, [HOLD, '{"verdict":"pass"}']);
    await start($);
    await prompt($, "add a counter");
    await edit($, `${ROOT}/src/app/header.ts`);
    const first = JSON.parse(h.fs.get(`${DIR}/log/progress.json`)!);
    expect(first).toMatchObject({ masterAfter: 3, profiles: { angular: { Signals: { holds: 1, passesSinceHold: 0, mastered: false } } } });
    expect(typeof first.updatedAt).toBe("number");
    await edit($, `${ROOT}/src/app/header.ts`);
    const second = JSON.parse(h.fs.get(`${DIR}/log/progress.json`)!);
    expect(second.profiles.angular.Signals).toMatchObject({ holds: 1, passesSinceHold: 1, mastered: false });
    const stored: any = h.store.get("progress");
    expect(stored.profiles.angular.Signals).toMatchObject({ holds: 1, passesSinceHold: 1, mastered: false });
  });

  test("a reply without a usable verdict lets the edit through but is no pass", async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.md`]: GATED }, [HOLD, "Looks fine to me.", '{"verdict":"maybe"}', null]);
    await start($);
    await prompt($, "add a counter");
    expect((await edit($, `${ROOT}/src/app/header.ts`)).deny).toBeDefined();
    for (let i = 0; i < 3; i++) expect((await edit($, `${ROOT}/src/app/header.ts`)).deny).toBeUndefined();
    expect(h.seen.tools).toBe(3);
    expect(log(h).map((x) => x.verdict)).toEqual(["hold", "unjudged", "unjudged", "unjudged"]);
    expect(JSON.parse(h.fs.get(`${DIR}/log/progress.json`)!).profiles.angular.Signals).toMatchObject({ holds: 1, passesSinceHold: 0, mastered: false });
  });

  test("after masterAfter passes a violation of the rule becomes a note, not a hold", async ($, on) => {
    const pass = '{"verdict":"pass"}';
    const h = harness(on, { [`${DIR}/angular.md`]: GATED }, [HOLD, pass, pass, pass, HOLD]);
    await start($);
    await prompt($, "add a counter");
    expect((await edit($, `${ROOT}/src/app/header.ts`)).deny).toBeDefined();
    for (let i = 0; i < 3; i++) expect((await edit($, `${ROOT}/src/app/header.ts`)).deny).toBeUndefined();
    expect(JSON.parse(h.fs.get(`${DIR}/log/progress.json`)!).profiles.angular.Signals).toMatchObject({ holds: 1, passesSinceHold: 3, mastered: true });
    const r = await edit($, `${ROOT}/src/app/footer.ts`);
    expect(h.asked[4].system).toContain('MASTERED: do not hold for these, report them as notes: "Signals"');
    expect(r.deny).toBeUndefined();
    expect(r.context[0]).toContain("- (angular, Signals, src/app/footer.ts) count is a plain field; make it signal(0).");
    const entries = log(h);
    expect(entries[entries.length - 1]).toMatchObject({ kind: "gate", verdict: "note", rule: "Signals", path: "src/app/footer.ts" });
  });

  test("disagree feedback lines reach the judge system prompt as REJECTED BEFORE", async ($, on) => {
    const oldLog = JSON.stringify({ at: 123, kind: "gate", profile: "angular", path: "src/a.ts", verdict: "hold", rule: "Signals", note: "first", violations: [{ rule: "Signals", note: "a readonly field is not state, make it a signal", source: "" }] });
    const fb = [
      { at: 200, session: "s0", entryAt: 123, kind: "gate", index: 0, profile: "angular", rule: "Signals", path: "src/a.ts", verdict: "disagree", comment: "readonly constants stay fields" },
      { at: 201, session: "s0", entryAt: 123, kind: "gate", index: 0, profile: "angular", rule: "Signals", path: "src/a.ts", verdict: "agree", comment: "AGREED LINE" },
      { at: 202, session: "s9", entryAt: 5, kind: "gate", index: 0, profile: "dotnet", rule: "Async", path: "api/x.cs", verdict: "disagree", comment: "OTHER PROFILE" },
    ].map((x) => JSON.stringify(x)).join("\n");
    const h = harness(on, { [`${DIR}/angular.md`]: GATED, [`${DIR}/log/s0.jsonl`]: `${oldLog}\n`, [`${DIR}/log/feedback.jsonl`]: `${fb}\n` });
    await start($);
    await prompt($, "add a counter");
    await edit($, `${ROOT}/src/app/header.ts`);
    const system = h.asked[0].system;
    expect(system).toContain("REJECTED BEFORE (do not repeat these corrections)");
    expect(system).toContain('- rule "Signals": a readonly field is not state, make it a signal (student: readonly constants stay fields)');
    expect(system).not.toContain("AGREED LINE");
    expect(system).not.toContain("OTHER PROFILE");
  });

  test("gated events, held and passed, reach the turn-end review", async ($, on) => {
    const h = harness(on, { [`${DIR}/angular.md`]: GATED }, [HOLD, '{"verdict":"pass"}', '{"notes":[]}']);
    await start($);
    await prompt($, "add a counter");
    await edit($, `${ROOT}/src/app/header.ts`);
    await edit($, `${ROOT}/src/app/header.ts`);
    await done($);
    expect(h.asked).toHaveLength(3);
    expect(h.asked[2].prompt).toContain("ACTIONS SINCE THE LAST REVIEW");
    expect(h.asked[2].prompt).toContain("[1] (angular) [held] EDIT src/app/header.ts");
    expect(h.asked[2].prompt).toContain("[2] (angular) [gate passed] EDIT src/app/header.ts");
    expect(log(h)[2]).toMatchObject({ kind: "review", events: 2, notes: [] });
  });

  test("a repo with no profiles folder leaves every event untouched", async ($, on) => {
    const h = harness(on, {}, [HOLD]);
    await start($);
    await prompt($, "add a counter");
    const r = await edit($, `${ROOT}/src/app/header.ts`);
    await done($);
    await prompt($, "again");
    expect(r.deny).toBeUndefined();
    expect(r.context ?? []).toHaveLength(0);
    expect(h.seen.tools).toBe(1);
    expect(h.asked).toHaveLength(0);
    expect(h.seen.prompts.every((p) => (p.context ?? []).length === 0)).toBe(true);
    expect(h.fs.size).toBe(0);
  });
});
