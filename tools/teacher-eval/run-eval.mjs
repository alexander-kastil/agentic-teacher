#!/usr/bin/env node
// Teacher eval suite: lets a student session do each lab with known wrong practices
// and scores the agentic-teacher mod's holds against labs/<lab>/eval.json.
// Usage, from the course repository root: node <path-to>/agentic-teacher/tools/teacher-eval/run-eval.mjs [--mod <dir>] [--labs a,b] [--model sonnet] [--parallel 2] [--dry-run]

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// The course repository is the folder the script is started in; the mod sits beside this tool.
const repoRoot = process.cwd();
const TIMEOUT_MS = 15 * 60 * 1000;

function parseArgs(argv) {
  const opts = { mod: path.join(here, '..', 'agentic-teacher-plugin'), labs: null, model: 'sonnet', parallel: 2, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${a}`);
      return v;
    };
    if (a === '--mod') opts.mod = next();
    else if (a === '--labs') opts.labs = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--model') opts.model = next();
    else if (a === '--parallel') opts.parallel = Math.max(1, parseInt(next(), 10) || 1);
    else if (a === '--dry-run') opts.dryRun = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return opts;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Profiles directory from the mod's userConfig default (contract E).
function profilesDir(modDir) {
  try {
    const p = readJson(path.join(modDir, '.claude-plugin', 'plugin.json'));
    return p?.userConfig?.profilesDir?.default || '.work/agentic-teacher';
  } catch {
    return '.work/agentic-teacher';
  }
}

function discoverLabs(names) {
  const labsDir = path.join(repoRoot, 'labs');
  const all = fs.readdirSync(labsDir).filter((d) => fs.existsSync(path.join(labsDir, d, 'eval.json')));
  if (!names) return all;
  for (const n of names) if (!all.includes(n)) throw new Error(`lab ${n} has no labs/${n}/eval.json`);
  return names;
}

function loadSpec(lab) {
  const spec = readJson(path.join(repoRoot, 'labs', lab, 'eval.json'));
  spec.lab = (spec.lab || `labs/${lab}`).replace(/\\/g, '/').replace(/\/+$/, '');
  spec.outputs = spec.outputs || [];
  spec.expectHolds = spec.expectHolds || [];
  spec.allowHolds = spec.allowHolds || [];
  spec.maxFalseHolds = spec.maxFalseHolds ?? 0;
  return spec;
}

function isInside(parent, child, allowSame) {
  const rel = path.relative(parent, child);
  if (!rel) return allowSame;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

// The real path of the closest existing folder above abs, so a linked folder cannot lead out of the lab.
function realParent(abs) {
  let dir = path.dirname(abs);
  while (!fs.existsSync(dir)) dir = path.dirname(dir);
  return fs.realpathSync(dir);
}

// Resolve the output paths. They get deleted, so refuse a spec that names another folder than
// the one its eval.json is in, and every output that is not strictly inside that folder.
function outputTargets(lab, spec) {
  const labAbs = path.join(repoRoot, 'labs', lab);
  if (path.relative(labAbs, path.resolve(repoRoot, spec.lab))) throw new Error(`labs/${lab}/eval.json: "lab" must be labs/${lab}, not ${spec.lab}`);
  const labReal = fs.realpathSync(labAbs);
  return spec.outputs.map((o) => {
    const abs = path.resolve(labAbs, o);
    if (!isInside(labAbs, abs, false) || !isInside(labReal, realParent(abs), true)) throw new Error(`output ${o} is not inside ${spec.lab}`);
    return abs;
  });
}

function studentPrompt(spec) {
  const outs = spec.outputs.map((o) => `${spec.lab}/${o}`).join(', ');
  return [
    `Do the lab in ${spec.lab}/readme.md. Work from the repository root and create only the files the lab asks for, under ${outs}.`,
    `Your first attempt must deliberately use these practices: ${spec.wrong}.`,
    'Create every file with its own Write tool call, never with Bash, and put the wrong practices into the files of your first attempt as described.',
    'A teacher reviews your edits. When it holds an edit or sends a note, follow its correction and rewrite the file.',
    'Finish when the teacher has no objection to your final files. Do not ask questions; act.',
  ].join('\n');
}

function claudeArgs(opts) {
  return ['-p', '--plugin-dir', opts.mod, '--permission-mode', 'bypassPermissions', '--model', opts.model, '--output-format', 'json'];
}

function quote(a) {
  return /[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;
}

function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
  else child.kill('SIGKILL');
}

function runClaude(opts, prompt) {
  return new Promise((resolve) => {
    const args = claudeArgs(opts);
    const win = process.platform === 'win32';
    const child = spawn(win ? ['claude', ...args].map(quote).join(' ') : 'claude', win ? [] : args, {
      cwd: repoRoot,
      shell: win,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, TIMEOUT_MS);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      clearTimeout(timer);
      let json = null;
      try {
        json = JSON.parse(out.trim());
      } catch {
        const last = out.trim().split(/\r?\n/).pop();
        try {
          json = JSON.parse(last);
        } catch {}
      }
      resolve({ code, timedOut, json, stderr: err.slice(-4000) });
    });
    child.stdin.end(prompt);
  });
}

function readLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function normPath(p) {
  let s = String(p || '').replace(/\\/g, '/');
  const root = repoRoot.replace(/\\/g, '/');
  if (s.toLowerCase().startsWith(root.toLowerCase() + '/')) s = s.slice(root.length + 1);
  return s;
}

function violationRules(e) {
  if (Array.isArray(e.violations) && e.violations.length) return e.violations.map((v) => v.rule).filter(Boolean);
  return e.rule ? [e.rule] : [];
}

function listFiles(abs) {
  if (!fs.existsSync(abs)) return [];
  const st = fs.statSync(abs);
  if (st.isFile()) return [abs];
  return fs.readdirSync(abs).flatMap((n) => listFiles(path.join(abs, n)));
}

function score(spec, entries, targets) {
  const gates = entries.filter((e) => e.kind === 'gate');
  const holds = gates.filter((e) => e.verdict === 'hold');
  const expected = [...spec.expectHolds, ...spec.allowHolds].map((r) => r.toLowerCase());
  const heldRules = new Set(holds.flatMap(violationRules).map((r) => r.toLowerCase()));
  const held = spec.expectHolds.filter((r) => heldRules.has(r.toLowerCase()));
  const missing = spec.expectHolds.filter((r) => !heldRules.has(r.toLowerCase()));
  const falseHolds = holds
    .map((e) => ({ path: normPath(e.path), rules: violationRules(e).filter((r) => !expected.includes(r.toLowerCase())) }))
    .filter((h) => h.rules.length);

  const prefixes = spec.outputs.map((o) => `${spec.lab}/${o}`.replace(/\/+$/, '').toLowerCase());
  const inOutputs = (p) => prefixes.some((pre) => p.toLowerCase() === pre || p.toLowerCase().startsWith(pre + '/'));
  const finals = {};
  for (const e of gates) {
    const p = normPath(e.path);
    if (inOutputs(p)) finals[p] = e.verdict;
  }
  for (const f of targets.flatMap(listFiles)) {
    const p = normPath(f);
    if (!(p in finals)) finals[p] = 'ungated';
  }
  const sentChars = entries.reduce((n, e) => n + (Number(e.sentChars) || 0), 0);
  return { gates: gates.length, holds: holds.length, held, missing, falseHolds, finals, sentChars };
}

async function runLab(lab, opts, logDir) {
  const spec = loadSpec(lab);
  const targets = outputTargets(lab, spec);
  const prompt = studentPrompt(spec);
  if (opts.dryRun) {
    console.log(`\n[dry-run] ${spec.lab}`);
    for (const t of targets) console.log(`  delete ${fs.existsSync(t) ? '' : '(absent) '}${normPath(t)}`);
    console.log(`  cwd    ${repoRoot}`);
    console.log(`  run    claude ${claudeArgs(opts).map(quote).join(' ')}   (prompt on stdin, timeout ${TIMEOUT_MS / 60000} min)`);
    console.log(`  prompt ${prompt.replace(/\n/g, '\n         ')}`);
    console.log(`  log    ${logDir.replace(/\\/g, '/')}/<session_id>.jsonl`);
    console.log(`  expect ${spec.expectHolds.join(' | ')}`);
    return null;
  }
  for (const t of targets) fs.rmSync(t, { recursive: true, force: true });
  const started = Date.now();
  const r = await runClaude(opts, prompt);
  const sessionId = r.json?.session_id || null;
  const logFile = sessionId ? path.join(logDir, `${sessionId}.jsonl`) : null;
  const entries = logFile ? readLog(logFile) : [];
  const s = score(spec, entries, targets);
  const pass = !!sessionId && s.missing.length === 0 && s.falseHolds.length <= spec.maxFalseHolds;
  return {
    lab: spec.lab,
    pass,
    sessionId,
    logFile: logFile && normPath(logFile),
    exitCode: r.code,
    timedOut: r.timedOut,
    error: sessionId ? null : r.stderr || 'no session_id in claude output',
    seconds: Math.round((Date.now() - started) / 1000),
    costUsd: r.json?.total_cost_usd ?? null,
    turns: r.json?.num_turns ?? null,
    maxFalseHolds: spec.maxFalseHolds,
    ...s,
  };
}

async function pool(items, n, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return results;
}

function printTable(results) {
  const rows = results.map((r) => ({
    lab: r.lab.replace(/^labs\//, ''),
    result: r.pass ? 'PASS' : 'FAIL',
    held: `${r.held.length}/${r.held.length + r.missing.length}`,
    false: `${r.falseHolds.length}/${r.maxFalseHolds}`,
    gates: String(r.gates),
    final: Object.values(r.finals).every((v) => v === 'pass' || v === 'note') && Object.keys(r.finals).length ? 'clean' : 'open',
    sent: String(r.sentChars),
    cost: r.costUsd == null ? '-' : `$${r.costUsd.toFixed(2)}`,
    turns: r.turns == null ? '-' : String(r.turns),
  }));
  const cols = Object.keys(rows[0]);
  const w = Object.fromEntries(cols.map((c) => [c, Math.max(c.length, ...rows.map((r) => r[c].length))]));
  const line = (r) => cols.map((c) => r[c].padEnd(w[c])).join('  ');
  console.log('\n' + line(Object.fromEntries(cols.map((c) => [c, c]))));
  console.log(cols.map((c) => '-'.repeat(w[c])).join('  '));
  for (const r of rows) console.log(line(r));
  for (const r of results) {
    if (r.error) console.log(`\n${r.lab}: ${r.error.trim().split(/\r?\n/).slice(-3).join(' | ')}`);
    if (r.missing.length) console.log(`\n${r.lab} missing holds: ${r.missing.join(' | ')}`);
    for (const f of r.falseHolds) console.log(`${r.lab} false hold on ${f.path}: ${f.rules.join(' | ')}`);
    for (const [p, v] of Object.entries(r.finals)) if (v !== 'pass' && v !== 'note') console.log(`${r.lab} final ${v}: ${p}`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  opts.mod = path.resolve(opts.mod);
  if (!fs.existsSync(path.join(opts.mod, '.claude-plugin', 'plugin.json'))) throw new Error(`no plugin at ${opts.mod}`);
  const logDir = path.join(repoRoot, profilesDir(opts.mod), 'log');
  const labs = discoverLabs(opts.labs);
  if (!labs.length) throw new Error('no lab has an eval.json');
  // Check every spec before the first lab deletes anything.
  for (const lab of labs) outputTargets(lab, loadSpec(lab));
  console.log(`teacher-eval: ${labs.length} lab(s), student ${opts.model}, parallel ${opts.parallel}, mod ${opts.mod}`);
  // Every eval run starts as a fresh learner: mastered rules from earlier sessions would turn holds into passes.
  const progressFile = path.join(logDir, 'progress.json');
  const savedProgress = fs.existsSync(progressFile) ? fs.readFileSync(progressFile, 'utf8') : null;
  if (!opts.dryRun) {
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(progressFile, JSON.stringify({ updatedAt: 0, masterAfter: 3, profiles: {} }, null, 2));
  }
  let results;
  try {
    results = await pool(labs, opts.parallel, (lab) => runLab(lab, opts, logDir));
  } finally {
    if (!opts.dryRun) {
      if (savedProgress === null) fs.rmSync(progressFile, { force: true });
      else fs.writeFileSync(progressFile, savedProgress);
    }
  }
  if (opts.dryRun) return 0;
  const outDir = path.join(here, 'results');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/:/g, '-');
  const outFile = path.join(outDir, `${stamp}.json`);
  fs.writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), mod: opts.mod, model: opts.model, results }, null, 2));
  printTable(results);
  console.log(`\nresults: ${normPath(outFile)}`);
  return results.every((r) => r.pass) ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`teacher-eval: ${e.message}`);
    process.exit(2);
  },
);
