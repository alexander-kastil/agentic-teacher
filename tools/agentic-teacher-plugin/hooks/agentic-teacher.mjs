const USER_ORIGINS = new Set(["composer", "bridge", "sdk"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit", "MultiEdit"]);
const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS"]);
const AGENT_TOOLS = new Set(["Agent", "Task", "Workflow"]);
const WRITES = /<<|(^|[^<>&|2])>{1,2}(?!&)|\btee\b|\bsed\s+-i|\bcp\b|\bmv\b|Set-Content|Add-Content|Out-File|New-Item/;
const REVIEW_AFTER = 8;
const KEEP_PROMPTS = 3;
const KEEP_REJECTED = 20;

const statsRef = { plugin: "agentic-teacher-plugin", key: "stats" };
const pendingRef = { plugin: "agentic-teacher-plugin", key: "pending" };
const bufferRef = { plugin: "agentic-teacher-plugin", key: "buffer" };
const promptsRef = { plugin: "agentic-teacher-plugin", key: "prompts" };
const holdsRef = { plugin: "agentic-teacher-plugin", key: "holds" };

const FRESH = { holds: 0, passes: 0, notes: 0, sentChars: 0, keptEvents: 0, droppedEvents: 0, last: null };

let profiles = null;
let active = new Set();
let reviewing = false;
let progress = null;
let feedback = { mtimeMs: -1, byProfile: {} };

export function register(on, options = {}) {
  const config = {
    model: String(options.model ?? "sonnet"),
    precheckModel: String(options.precheckModel ?? "haiku"),
    profilesDir: String(options.profilesDir ?? ".work/agentic-teacher"),
    maxHolds: Number(options.maxHolds ?? 3),
    masterAfter: Number(options.masterAfter ?? 3),
    mode: String(options.mode ?? ""),
  };

  on("session.start", async ($, e, next) => {
    const result = await next(e);
    profiles = null;
    active = new Set();
    progress = null;
    feedback = { mtimeMs: -1, byProfile: {} };
    await load($, config).catch(() => {});
    await loadProgress($, config).catch(() => {});
    await loadFeedback($, config).catch(() => {});
    return result;
  });

  on("prompt.submit", async ($, e, next) => {
    if (!USER_ORIGINS.has(e.origin?.kind)) return next(e);
    const text = String(e.text ?? "").trim();
    if (text === "") return next(e);
    const list = await load($, config).catch(() => []);
    if (list.length === 0) return next(e);
    const prompts = (await get($, "prompts", [])).concat(cap(text, 1500)).slice(-KEEP_PROMPTS);
    await $.state.set(promptsRef, prompts);
    const notes = await take($);
    if (notes.length === 0) return next(e);
    return next({ ...e, context: [...(e.context ?? []), render(notes)] });
  });

  on("tool.call", async ($, e, next) => {
    const list = await load($, config).catch(() => []);
    if (list.length === 0) return next(e);
    const root = await $.session.root().catch(() => "");
    const event = describe(e, root);
    const matched = route(list, event);
    if (matched.length === 0) {
      await bump($, { droppedEvents: 1 });
      return next(e);
    }
    const gating = matched.filter((p) => p.gate.includes(event.kind));
    if (gating.length > 0) {
      const gated = [];
      const held = await gate($, config, gating, event, gated);
      if (gated.length > 0) await keep($, config, gated);
      if (held) return { deny: held };
    }
    const result = await next(e);
    if (result?.deny) return result;
    const watching = matched.filter((p) => !p.gate.includes(event.kind));
    if (watching.length > 0) await keep($, config, [{ kind: event.kind, profiles: watching.map((p) => p.name), text: event.text }]);
    const notes = await take($);
    if (notes.length === 0) return result;
    return { ...result, context: [...(result.context ?? []), render(notes)] };
  });

  on("turn.complete", async ($, e, next) => {
    const result = await next(e);
    if (!e.agentId) await review($, config).catch(() => {});
    return result;
  });

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    const below = await next(e);
    if (e.props.hasSurvey) return below;
    const s = await get($, "stats", FRESH);
    if (s.holds + s.notes === 0) return below;
    const { Box, Text } = $.ui.resolve(e);
    const last = s.last ? `   last: ${cap(s.last.note, 90)}` : "";
    const line = Box({
      flexDirection: "row",
      paddingX: 1,
      children: [Text({ color: "magenta", children: `teacher · ${s.holds} held · ${s.notes} notes${last}` })],
    });
    return Box({ flexDirection: "column", children: below ? [line, below] : [line] });
  });
}

async function keep($, config, events) {
  const buffer = (await get($, "buffer", [])).concat(events);
  await $.state.set(bufferRef, buffer);
  await bump($, { keptEvents: events.length });
  if (buffer.length >= REVIEW_AFTER) void review($, config).catch(() => {});
}

async function load($, config) {
  if (profiles) return profiles;
  const root = await $.session.root();
  const dir = join(root, config.profilesDir);
  if (!(await $.fs.exists(dir))) {
    profiles = [];
    return profiles;
  }
  const entries = await $.fs.list(dir);
  const found = [];
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (entry.kind !== "file" || !name.endsWith(".md") || name === "readme.md" || name.endsWith(".draft.md")) continue;
    const text = await $.fs.read(join(dir, entry.name));
    const profile = parseProfile(String(text), entry.name.replace(/\.md$/i, ""));
    if (profile) found.push(profile);
  }
  profiles = found;
  return profiles;
}

export function parseProfile(text, fallbackName) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z]+):\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  const list = (v) => String(v ?? "").replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  const applies = list(meta.applies);
  const rules = m[2].trim();
  return {
    name: meta.name || fallbackName,
    applies,
    patterns: applies.map(globToRegex),
    watch: list(meta.watch).length ? list(meta.watch) : ["prompt", "edit"],
    gate: list(meta.gate),
    mode: String(meta.mode ?? "").trim().toLowerCase() === "socratic" ? "socratic" : "direct",
    rules,
    sections: parseSections(rules),
  };
}

export function parseSections(body) {
  const sections = [];
  let current = null;
  for (const line of String(body).split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h && !line.startsWith("###")) {
      current = { rule: h[1], source: "" };
      sections.push(current);
      continue;
    }
    const s = /^\s*Source:\s*(.+?)\s*$/.exec(line);
    if (current && s && !current.source) current.source = s[1];
  }
  return sections;
}

export function describe(e, root) {
  const tool = String(e.tool);
  const rel = (p) => relative(String(p ?? ""), root);
  if (EDIT_TOOLS.has(tool)) {
    const path = rel(e.file_path ?? e.notebook_path);
    if (tool === "Write") return { kind: "edit", paths: [path], text: `WRITE ${path}\n${cap(e.content, 4000)}` };
    if (tool === "NotebookEdit") return { kind: "edit", paths: [path], text: `NOTEBOOK ${path}\n${cap(e.new_source, 2000)}` };
    if (Array.isArray(e.edits)) {
      const body = e.edits.map((x) => `--- old\n${cap(x.old_string, 600)}\n+++ new\n${cap(x.new_string, 1200)}`).join("\n");
      return { kind: "edit", paths: [path], text: `EDIT ${path}\n${cap(body, 4000)}` };
    }
    return { kind: "edit", paths: [path], text: `EDIT ${path}\n--- old\n${cap(e.old_string, 800)}\n+++ new\n${cap(e.new_string, 2000)}` };
  }
  if (tool === "Bash" || tool === "PowerShell") {
    const command = String(e.command ?? "");
    const paths = (command.match(/[\w.\-/\\:]+/g) ?? []).filter((t) => /[/\\]/.test(t)).map(rel);
    if (WRITES.test(command.replace(/[12]?>>?\s*\/dev\/null/g, ""))) return { kind: "edit", paths: writeTargets(command, root, paths), text: `${tool.toUpperCase()} (writes files) ${cap(command, 4000)}` };
    return { kind: "bash", paths, text: `${tool.toUpperCase()} ${cap(command, 800)}` };
  }
  if (AGENT_TOOLS.has(tool)) return { kind: "agent", paths: [], text: `${tool.toUpperCase()} ${cap(e.description, 120)}: ${cap(e.prompt ?? e.script, 800)}` };
  if (READ_TOOLS.has(tool)) {
    const path = rel(e.file_path ?? e.path ?? "");
    return { kind: "read", paths: path ? [path] : [], text: `${tool.toUpperCase()} ${path} ${cap(e.pattern, 120)}`.trim() };
  }
  return { kind: "other", paths: [], text: `TOOL ${tool}` };
}

export function writeTargets(command, root, paths) {
  const found = [];
  const expand = (t) => t.replace(/^["']|["']$/g, "").replace(/\$\{?(\w+)\}?/g, (m, name) => vars[name] ?? m);
  const vars = {};
  for (const m of command.matchAll(/(?:^|[\s;&])(\w+)=("[^"]*"|'[^']*'|[^\s;&]+)/g)) vars[m[1]] = m[2].replace(/^["']|["']$/g, "");
  for (const m of command.matchAll(/(?:^|[^<>&|2])>{1,2}\s*("[^"]+"|'[^']+'|[^\s;&|<>]+)/g)) found.push(expand(m[1]));
  for (const m of command.matchAll(/\btee\s+(?:-a\s+)?("[^"]+"|'[^']+'|[^\s;&|<>]+)/g)) found.push(expand(m[1]));
  const targets = found.filter((t) => t !== "/dev/null" && !t.startsWith("&")).map((t) => relative(t, root));
  return [...new Set([...targets, ...paths])];
}

export function route(list, event) {
  const hit = list.filter((p) => p.watch.includes(event.kind) && event.paths.some((path) => matches(p, path)));
  for (const p of hit) active.add(p.name);
  if (hit.length > 0 || event.paths.length > 0 && event.kind !== "bash") return hit;
  return list.filter((p) => p.watch.includes(event.kind) && (p.applies.length === 0 || active.has(p.name)));
}

function matches(profile, path) {
  if (profile.patterns.length === 0) return true;
  return profile.patterns.some((re) => re.test(path));
}

async function gate($, config, gating, event, buffered) {
  const holds = await get($, "holds", {});
  const path = event.paths[0] ?? "";
  const prompts = await get($, "prompts", []);
  await loadProgress($, config).catch(() => {});
  await loadFeedback($, config).catch(() => {});
  for (const profile of gating) {
    const key = `${profile.name}:${path}`;
    const mode = config.mode.toLowerCase() === "socratic" ? "socratic" : profile.mode;
    let sentChars = 0;
    let precheck = null;
    if (config.precheckModel) {
      const system = precheckSystem(profile);
      const prompt = `PROPOSED ACTION\n${event.text}`;
      const r = await $.model.complete({ model: config.precheckModel, system, prompt, maxTokens: 10, timeoutMs: 30_000 }).catch(() => null);
      sentChars += system.length + prompt.length;
      if (r?.isAnswered) precheck = String(r.text ?? "").trim().toLowerCase().replace(/[^a-z]/g, "") === "clean" ? "clean" : "suspicious";
      if (precheck === "clean") {
        await bump($, { sentChars, passes: 1 });
        await passed($, config, profile, path);
        await log($, config, { kind: "gate", profile: profile.name, path, verdict: "pass", sentChars, precheck, action: cap(event.text, 4000) });
        buffered.push({ kind: event.kind, profiles: [profile.name], text: event.text, verdict: "pass" });
        continue;
      }
    }
    const mastered = masteredRules(profile.name);
    const system =
      teacherSystem([profile]) +
      (mastered.length ? `\nMASTERED: do not hold for these, report them as notes: ${mastered.map((r) => `"${r}"`).join(", ")}\n` : "") +
      "\nReply with one JSON object only: {\"verdict\":\"pass\"|\"hold\",\"violations\":[{\"rule\":\"<rule heading>\",\"note\":\"<what breaks the rule and the correct practice, at most three sentences>\"}]}. List every rule the action breaks. Hold only for a clear violation of a rule above.";
    const prompt = `${promptBlock(prompts)}\nPROPOSED ACTION\n${event.text}`;
    const r = await $.model.complete({ model: config.model, system, prompt, maxTokens: 900, timeoutMs: 60_000 });
    sentChars += system.length + prompt.length;
    await bump($, { sentChars });
    const verdict = r.isAnswered ? parseJson(r.text) : null;
    if (verdict?.verdict !== "hold" && verdict?.verdict !== "pass") {
      // No usable verdict: the edit goes through, but it is no pass and earns no mastery.
      await log($, config, { kind: "gate", profile: profile.name, path, verdict: "unjudged", sentChars, precheck, action: cap(event.text, 4000) });
      buffered.push({ kind: event.kind, profiles: [profile.name], text: event.text });
      continue;
    }
    if (verdict.verdict === "pass") {
      await bump($, { passes: 1 });
      await passed($, config, profile, path);
      await log($, config, { kind: "gate", profile: profile.name, path, verdict: "pass", sentChars, precheck, action: cap(event.text, 4000) });
      buffered.push({ kind: event.kind, profiles: [profile.name], text: event.text, verdict: "pass" });
      continue;
    }
    const at = await $.clock.now();
    const violations = readViolations(verdict).map((v) => ({ rule: v.rule, note: v.note, source: sourceOf(profile, v.rule) }));
    const masteredSet = new Set(mastered.map((r) => r.toLowerCase()));
    const live = violations.filter((v) => !masteredSet.has(v.rule.toLowerCase()));
    const pastMax = (holds[key] ?? 0) >= config.maxHolds;
    const isHold = live.length > 0 && !pastMax;
    const shown = isHold ? live : violations;
    const first = shown[0];
    await log($, config, {
      kind: "gate",
      profile: profile.name,
      path,
      verdict: isHold ? "hold" : "note",
      sentChars,
      precheck,
      rule: first.rule,
      note: first.note,
      source: first.source,
      violations,
      action: cap(event.text, 4000),
      mode,
    });
    buffered.push({ kind: event.kind, profiles: [profile.name], text: event.text, verdict: isHold ? "hold" : "note" });
    const asNotes = (list) => list.map((v) => ({ profile: profile.name, rule: v.rule, note: v.note, source: v.source, path, at }));
    if (!isHold) {
      await queue($, asNotes(violations));
      continue;
    }
    const quiet = violations.filter((v) => masteredSet.has(v.rule.toLowerCase()));
    if (quiet.length > 0) await queue($, asNotes(quiet));
    await heldRules($, config, profile, live, path);
    await $.state.set(holdsRef, { ...holds, [key]: (holds[key] ?? 0) + 1 });
    const note = asNotes([first])[0];
    await bump($, { holds: 1, last: note });
    try {
      void Promise.resolve($.ui.toast(`teacher held ${path}: ${cap(first.note || first.rule, 120)}`)).catch(() => {});
    } catch {}
    return denyText(profile.name, live, mode);
  }
  return null;
}

function readViolations(verdict) {
  const raw = Array.isArray(verdict.violations) && verdict.violations.length > 0 ? verdict.violations : [{ rule: verdict.rule, note: verdict.note }];
  return raw.map((v) => ({ rule: String(v?.rule ?? ""), note: String(v?.note ?? "") }));
}

function sourceOf(profile, rule) {
  const r = String(rule).toLowerCase();
  return (profile.sections ?? []).find((s) => s.rule.toLowerCase() === r)?.source ?? "";
}

export function denyText(name, violations, mode) {
  const rules = violations.map((v) => `"${v.rule}"`).join(", ");
  const head = `agentic-teacher held this change (profile ${name}, ${violations.length > 1 ? "rules" : "rule"} ${rules})`;
  const src = (v) => (v.source ? ` (Source: ${v.source})` : "");
  if (mode === "socratic") {
    const lines = violations.map((v) => `- "${v.rule}"${src(v)}`).join("\n");
    return `${head}. Rules broken:\n${lines}\nBefore you rewrite, first state in one sentence for each rule why your change is wrong, then rewrite it following the rules and try again.`;
  }
  if (violations.length === 1) {
    const v = violations[0];
    return `${head}: ${v.note}${src(v)} Rewrite it following the rules and try again.`;
  }
  const lines = violations.map((v) => `- "${v.rule}": ${v.note}${src(v)}`).join("\n");
  return `${head}:\n${lines}\nRewrite it following the rules and try again.`;
}

function precheckSystem(profile) {
  return `You screen a coding agent's proposed action against the rules of the profile ${profile.name}. A stricter teacher judges every action you mark suspicious, so a false "suspicious" costs little and a false "clean" lets a mistake through.\n\n${profile.rules}\n\nCheck the action against every rule above, one by one. Reply with exactly one word: "clean" only when you are certain it breaks none of them, otherwise "suspicious".`;
}

async function review($, config) {
  if (reviewing) return;
  const buffer = await get($, "buffer", []);
  if (buffer.length === 0) return;
  reviewing = true;
  try {
    await $.state.set(bufferRef, []);
    const names = [...new Set(buffer.flatMap((b) => b.profiles))];
    const involved = (profiles ?? []).filter((p) => names.includes(p.name));
    if (involved.length === 0) return;
    await loadFeedback($, config).catch(() => {});
    const prompts = await get($, "prompts", []);
    const system = teacherSystem(involved) + "\nReply with one JSON object only: {\"notes\":[{\"profile\":\"<name>\",\"rule\":\"<rule heading>\",\"note\":\"<what broke the rule and the correct practice, at most three sentences>\"}]}. Actions marked [held] were already stopped and corrected; review the whole sequence. Use an empty list when nothing clearly breaks a rule.";
    const tag = (b) => (b.verdict === "hold" ? " [held]" : b.verdict === "note" ? " [noted]" : b.verdict === "pass" ? " [gate passed]" : "");
    const prompt = `${promptBlock(prompts)}\nACTIONS SINCE THE LAST REVIEW\n${buffer.map((b, i) => `[${i + 1}] (${b.profiles.join(",")})${tag(b)} ${b.text}`).join("\n\n")}`;
    const r = await $.model.complete({ model: config.model, system, prompt: cap(prompt, 60_000), maxTokens: 1200, timeoutMs: 120_000 });
    await bump($, { sentChars: system.length + Math.min(prompt.length, 60_000) });
    if (!r.isAnswered) return;
    const parsed = parseJson(r.text);
    const at = await $.clock.now();
    const notes = (Array.isArray(parsed?.notes) ? parsed.notes : [])
      .map((n) => {
        const profile = String(n.profile ?? "");
        const rule = String(n.rule ?? "");
        const owner = involved.find((p) => p.name === profile);
        return { profile, rule, note: String(n.note ?? ""), source: owner ? sourceOf(owner, rule) : "", path: null, at };
      })
      .filter((n) => n.note);
    await log($, config, { kind: "review", events: buffer.length, notes, sentChars: system.length + prompt.length });
    if (notes.length > 0) await queue($, notes);
  } finally {
    reviewing = false;
  }
}

function teacherSystem(list) {
  const body = list.map((p) => `## Profile: ${p.name}\n${p.rules}${rejectedBlock(p.name)}`).join("\n\n");
  return `You are a teacher watching a coding agent work. You judge its actions only against the rules below and ignore everything else (style, naming, taste).\n\n${body}\n`;
}

function rejectedBlock(name) {
  const lines = feedback.byProfile[name] ?? [];
  if (lines.length === 0) return "";
  const rows = lines.map((f) => `- rule "${f.rule}"${f.note ? `: ${f.note}` : ""}${f.comment ? ` (student: ${f.comment})` : ""}`);
  return `\n\nREJECTED BEFORE (do not repeat these corrections)\n${rows.join("\n")}`;
}

async function loadFeedback($, config) {
  const root = await $.session.root();
  const dir = join(root, config.profilesDir, "log");
  const path = join(dir, "feedback.jsonl");
  if (!(await $.fs.exists(path))) {
    feedback = { mtimeMs: -1, byProfile: {} };
    return;
  }
  const stat = await $.fs.stat(path);
  if (stat.mtimeMs === feedback.mtimeMs) return;
  const lines = String(await $.fs.read(path)).split(/\r?\n/).map((l) => parseLine(l)).filter((x) => x && x.verdict === "disagree");
  const sessions = {};
  const byProfile = {};
  for (const f of lines) (byProfile[f.profile] ??= []).push(f);
  for (const name of Object.keys(byProfile)) {
    const latest = byProfile[name].slice(-KEEP_REJECTED);
    for (const f of latest) {
      if (!f.note && f.session) {
        if (!(f.session in sessions)) {
          const logPath = join(dir, `${f.session}.jsonl`);
          sessions[f.session] = (await $.fs.exists(logPath).catch(() => false))
            ? String(await $.fs.read(logPath)).split(/\r?\n/).map((l) => parseLine(l)).filter(Boolean)
            : [];
        }
        f.note = noteFor(sessions[f.session], f);
      }
    }
    byProfile[name] = latest.map((f) => ({ rule: String(f.rule ?? ""), note: String(f.note ?? ""), comment: String(f.comment ?? "") }));
  }
  feedback = { mtimeMs: stat.mtimeMs, byProfile };
}

function noteFor(entries, f) {
  const entry = entries.find((x) => x.at === f.entryAt && (!f.kind || x.kind === f.kind));
  if (!entry) return "";
  const i = Number(f.index ?? 0);
  if (entry.kind === "review") return String(entry.notes?.[i]?.note ?? "");
  return String(entry.violations?.[i]?.note ?? entry.note ?? "");
}

function parseLine(line) {
  if (!line.trim()) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

async function readProgress($, config) {
  let stored = null;
  try {
    const root = await $.session.root();
    const path = join(root, config.profilesDir, "log", "progress.json");
    if (await $.fs.exists(path)) stored = JSON.parse(String(await $.fs.read(path)));
  } catch {}
  if (!stored) {
    try {
      stored = await $.store.get("progress");
    } catch {}
  }
  return stored && typeof stored === "object" && stored.profiles ? stored : { profiles: {} };
}

async function loadProgress($, config) {
  progress = await readProgress($, config);
  return progress;
}

function masteredRules(name) {
  const rules = progress?.profiles?.[name] ?? {};
  return Object.entries(rules).filter(([, r]) => r.mastered).map(([rule]) => rule);
}

async function heldRules($, config, profile, violations, path) {
  await updateProgress($, config, (profiles) => {
    const rules = (profiles[profile.name] ??= {});
    for (const v of violations) {
      const r = (rules[v.rule] ??= { holds: 0, passesSinceHold: 0, mastered: false });
      r.holds += 1;
      r.passesSinceHold = 0;
      r.mastered = false;
      r.paths = [...new Set([...(r.paths ?? []), path])].slice(-20);
    }
  });
}

async function passed($, config, profile, path) {
  await updateProgress($, config, (profiles) => {
    for (const r of Object.values(profiles[profile.name] ?? {})) {
      if (r.holds > 0 && (r.paths ?? []).includes(path)) {
        r.passesSinceHold += 1;
        r.mastered = r.passesSinceHold >= config.masterAfter;
      }
    }
  });
}

async function updateProgress($, config, change) {
  const base = await readProgress($, config);
  change(base.profiles);
  const data = { updatedAt: await $.clock.now(), masterAfter: config.masterAfter, profiles: base.profiles };
  progress = data;
  try {
    await $.store.set("progress", data);
  } catch {}
  try {
    const root = await $.session.root();
    await $.fs.write(join(root, config.profilesDir, "log", "progress.json"), `${JSON.stringify(data, null, 2)}
`);
  } catch {}
}

function promptBlock(prompts) {
  if (prompts.length === 0) return "USER PROMPTS\n(none)\n";
  return `USER PROMPTS (most recent last)\n${prompts.map((p) => `> ${p}`).join("\n")}\n`;
}

async function queue($, notes) {
  const pending = (await get($, "pending", [])).concat(notes);
  await $.state.set(pendingRef, pending);
  await bump($, { notes: notes.length, last: notes[notes.length - 1] });
}

async function take($) {
  const pending = await get($, "pending", []);
  if (pending.length > 0) await $.state.set(pendingRef, []);
  return pending;
}

export function render(notes) {
  const lines = notes.map((n) => `- (${n.profile}${n.rule ? `, ${n.rule}` : ""}${n.path ? `, ${n.path}` : ""}) ${n.note}${n.source ? ` Source: ${n.source}` : ""}`);
  return `agentic-teacher notes. A teacher reviewed your recent actions against this repository's teaching rules. Correct what they name before you continue:\n${lines.join("\n")}`;
}

async function bump($, delta) {
  const s = await get($, "stats", FRESH);
  const next = { ...s };
  for (const [k, v] of Object.entries(delta)) next[k] = k === "last" ? v : (s[k] ?? 0) + v;
  await $.state.set(statsRef, next);
}

async function log($, config, entry) {
  try {
    const root = await $.session.root();
    const id = await $.session.id();
    const path = join(root, config.profilesDir, "log", `${id}.jsonl`);
    const prior = (await $.fs.exists(path)) ? String(await $.fs.read(path)) : "";
    await $.fs.write(path, `${prior}${JSON.stringify({ at: await $.clock.now(), ...entry })}\n`);
  } catch {}
}

async function get($, key, fallback) {
  const read =
    key === "stats" ? $.state.get(statsRef)
    : key === "pending" ? $.state.get(pendingRef)
    : key === "buffer" ? $.state.get(bufferRef)
    : key === "prompts" ? $.state.get(promptsRef)
    : $.state.get(holdsRef);
  const { value } = await read;
  return value ?? fallback;
}

export function parseJson(text) {
  const s = String(text ?? "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
}

export function globToRegex(glob) {
  let re = "";
  const g = glob.replace(/\\/g, "/");
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      if (g[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

export function relative(path, root) {
  const drive = (s) => s.replace(/\\/g, "/").replace(/^\/([a-zA-Z])\//, "$1:/");
  const p = drive(String(path));
  const r = drive(String(root ?? "")).replace(/\/$/, "");
  if (r && p.toLowerCase().startsWith(`${r.toLowerCase()}/`)) return p.slice(r.length + 1);
  return p.replace(/^\.\//, "");
}

function join(a, ...rest) {
  return rest.reduce((acc, b) => `${String(acc).replace(/[\\/]+$/, "")}/${String(b).replace(/^[\\/]+/, "")}`, a);
}

function cap(v, n) {
  const s = String(v ?? "");
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
