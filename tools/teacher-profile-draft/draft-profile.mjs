#!/usr/bin/env node
// Drafts a teacher profile (contract A) for one course module with claude -p.
// Usage, from the course repository root: node <path-to>/agentic-teacher/tools/teacher-profile-draft/draft-profile.mjs <class folder | class-metadata.json> <module id> [--out <path>]
// Default output: .work/agentic-teacher/<module-slug>.draft.md (the mod ignores *.draft.md until renamed).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = process.cwd();

const CAP_KNOWLEDGE = 12000;
const CAP_NARRATION = 800;
const CAP_SLIDES = 14000;
const CAP_LAB = 8000;

function cap(text, n) {
  const s = String(text || '').trim();
  return s.length > n ? s.slice(0, n) + '\n[...truncated]' : s;
}

function parseArgs(argv) {
  const pos = [];
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out = argv[++i];
    else pos.push(argv[i]);
  }
  if (pos.length !== 2 || (out !== null && !out)) {
    throw new Error('usage: draft-profile.mjs <class folder | class-metadata.json path> <module id> [--out <path>]');
  }
  let p = path.resolve(pos[0]);
  if (fs.statSync(p).isDirectory()) p = path.join(p, 'class-metadata.json');
  return { coursePath: p, slug: pos[1], out };
}

function buildPrompt(course, mod) {
  const slides = (mod.slides || [])
    .slice()
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
    .map((s) => `### Slide ${s.sequence}: ${s.title}\n${cap(s.narrationText, CAP_NARRATION)}`)
    .join('\n\n');
  const labs = (mod.labs || [])
    .map((l) => `### Lab "${l.title}"\n${cap(l.markdownContent, CAP_LAB)}`)
    .join('\n\n');
  return `You write teacher profiles for an agentic teacher that watches a student's Claude Code session and holds edits that break a rule.

Write ONE teacher profile for the course module below. Reply with the profile file only: no preamble, no code fence.

Format, exactly:
---
name: ${mod.slug}
applies: labs/**
watch: prompt, edit, bash
gate: edit
mode: direct
---

## <rule heading: an imperative one-liner a reviewer can check against a code edit>
Source: <the slide or lab it comes from, written as: slide <n> "<slide title>" or lab "<lab title>">
<one or two sentences: what the rule requires and what breaks it>
Wrong: \`<short code>\`. Correct: \`<short code>\`

Rules for the rules:
- 5 to 8 rules, each a distinct, checkable coding practice taught in this module; no generic advice.
- Every rule has exactly one Source line citing a slide title or the lab title from the material below.
- Rule headings are unique and stay on one line.
- No em dashes.

Course: ${course.title}
Module ${mod.sequence}: ${mod.title} (${mod.slug})

## Knowledge
${cap(mod.knowledgeMarkdown, CAP_KNOWLEDGE)}

## Slides
${cap(slides, CAP_SLIDES)}

## Labs
${labs || '(none)'}
`;
}

function runClaude(prompt) {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--model', 'sonnet', '--tools', '', '--output-format', 'text'];
    const win = process.platform === 'win32';
    const cmd = win ? 'claude -p --model sonnet --tools "" --output-format text' : 'claude';
    const child = spawn(cmd, win ? [] : args, { cwd: repoRoot, shell: win, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`claude exited ${code}: ${err.slice(-2000)}`))));
    child.stdin.end(prompt);
  });
}

function clean(text) {
  let s = text.trim();
  const fence = s.match(/^```[a-z]*\r?\n([\s\S]*?)\r?\n```$/);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('---');
  if (start > 0) s = s.slice(start);
  return s.replace(/—/g, ', ') + '\n';
}

function check(text) {
  const problems = [];
  if (!/^---\r?\n[\s\S]*?\r?\n---/.test(text)) problems.push('no front matter');
  const rules = text.split(/\r?\n/).filter((l) => /^## /.test(l));
  if (rules.length < 5 || rules.length > 8) problems.push(`${rules.length} rules (want 5 to 8)`);
  const sections = text.split(/\r?\n(?=## )/).slice(1);
  const noSource = sections.filter((s) => !/^Source: .+/m.test(s)).map((s) => s.split(/\r?\n/)[0]);
  if (noSource.length) problems.push(`no Source line in: ${noSource.join(' | ')}`);
  return { rules, problems };
}

// Reads a local pointer (relative to the class folder); source and URL pointers are skipped.
function readPointer(dir, ptr) {
  if (!ptr || /^([a-z0-9-]+:|https?:)/i.test(ptr)) return '';
  const f = path.join(dir, ptr);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
}

// Maps a class/1 module to the shape buildPrompt reads, from the pointer files.
function loadModule(dir, m) {
  const slides = (m.narration || []).map((ptr, i) => {
    const lines = readPointer(dir, ptr).replace(/\r\n/g, '\n').split('\n');
    const title = (lines[0] || '').replace(/^#\s*/, '').trim();
    return { sequence: i + 1, title, narrationText: lines.slice(1).join('\n').trim() };
  });
  return {
    slug: m.id,
    sequence: m.number,
    title: m.title,
    knowledgeMarkdown: readPointer(dir, m.knowledge),
    slides,
    labs: (m.labs || []).map((l) => ({ title: l.title, markdownContent: readPointer(dir, l.guide) })),
  };
}

async function main() {
  const { coursePath, slug, out } = parseArgs(process.argv.slice(2));
  const course = JSON.parse(fs.readFileSync(coursePath, 'utf8'));
  const raw = (course.modules || []).find((m) => m.id === slug);
  if (!raw) throw new Error(`module ${slug} not in ${coursePath}; have: ${(course.modules || []).map((m) => m.id).join(', ')}`);
  const mod = loadModule(path.dirname(coursePath), raw);
  course.title = course.course?.title ?? course.title;
  const prompt = buildPrompt(course, mod);
  const target = out ? path.resolve(out) : path.join(repoRoot, '.work', 'agentic-teacher', `${slug}.draft.md`);
  console.log(`draft-profile: ${mod.title} (${slug}), prompt ${prompt.length} chars`);
  const text = clean(await runClaude(prompt));
  const { rules, problems } = check(text);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  console.log(`wrote ${target}`);
  for (const r of rules) console.log(`  ${r}`);
  if (problems.length) {
    console.log(`check: ${problems.join('; ')}`);
    return 1;
  }
  console.log('check: ok');
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`draft-profile: ${e.message}`);
    process.exit(2);
  },
);
