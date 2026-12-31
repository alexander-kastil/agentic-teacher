# Class Teacher setup guide

![Class Teacher in VS Code](docs/images/class-teacher-main.png)

This guide is for two readers:

- **Learning developers** who work through labs with Claude Code and want a teacher that corrects the agent against the course's rules.
- **Course authors** who write the teacher profiles and check that the teacher holds what it should.

Two parts work together. The **agentic-teacher mod** runs inside Claude Code: it sees every prompt and tool call, judges them against the repository's teacher profiles, holds edits that break a rule and feeds notes back. The **Class Teacher VS Code extension** only reads what the mod writes and shows it: corrections, profiles and progress, plus Agree and Disagree buttons.

## 1. Prerequisites

- [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and signed in (`claude --version` works in a terminal).
- [VS Code](https://code.visualstudio.com/) 1.100 or newer.
- Node.js 20 or newer, only for the eval suite and the profile drafter (section 7).

## 2. Install the mod

```bash
claude plugin marketplace add alexander-kastil/agentic-teacher
claude plugin install agentic-teacher-plugin@agentic-teacher
```

Add `--scope project` to the install to enable the mod only in the current repository. To run a local checkout of the mod instead (when working on the mod itself), start Claude Code with:

```bash
claude --plugin-dir <path-to>/agentic-teacher/tools/agentic-teacher-plugin
```

The mod loads its profiles at session start, so start a new Claude Code session after installing. To pick up a new version: `claude plugin marketplace update agentic-teacher`, then `/plugin update agentic-teacher-plugin@agentic-teacher`.

## 3. Install the extension

Install **Class Teacher** from the Visual Studio Marketplace:

```bash
code --install-extension integrations-at.agentic-teacher
```

Or in VS Code: Extensions view (`Ctrl+Shift+X`), search for **Class Teacher**, and click **Install**. The **Get started with Class Teacher** walkthrough opens after the install; **Class Teacher: Open Welcome** in the command palette opens it again. Click the **Class Teacher** icon in the activity bar to open four views: Classes, Corrections, Profiles and Progress.

## 4. Add teacher profiles

A profile is one Markdown file per topic in `.work/agentic-teacher/<name>.md` at the repository root. `README.md` and files ending in `.draft.md` in that folder are not loaded. A file without front matter is skipped by the mod.

```markdown
---
name: clean-code
applies: src/**/*.ts, test/**/*.ts
watch: prompt, edit
gate: edit
mode: direct
---

## No any types

Use explicit types instead of `any`. Declare an interface for object shapes.
Source: TypeScript handbook, Everyday Types

## Small functions

Keep functions under 30 lines; extract a named helper instead.
Source: Clean Code, chapter 3
```

Front matter keys (lists are comma separated; `[a, b]` also works):

| Key | Meaning |
| --- | --- |
| `name` | Profile name shown in the log and the views. Defaults to the file name. |
| `applies` | Globs of the repo-relative paths the profile covers (`*`, `**`, `?`; case-insensitive). Empty means every path. |
| `watch` | Event kinds the teacher sees: `prompt`, `edit`, `bash`, `agent`, `read`, `other`. Default `prompt, edit`. |
| `gate` | Kinds the teacher may hold before they run, usually `edit`. Watched kinds that are not gated are only reviewed at turn end. |
| `mode` | `direct` (default) or `socratic`. |

**Rules.** Every `## heading` in the body is one rule; the heading is the rule's name everywhere (log, feedback, progress, eval). Write the rule as a short instruction with the correct practice. A line `Source: <text>` inside the section names where the rule comes from (a book chapter, a docs page, a module of the course). The teacher quotes it in every hold and note. `###` headings are part of the rule above them, not new rules.

**Modes.** In `direct` mode a hold lists every broken rule with the teacher's note and its Source and tells the agent to rewrite the change. In `socratic` mode the hold names the broken rules with their Source and asks the agent to first state in one sentence for each rule why its change is wrong, then rewrite it.

**How events are classified.** Edit, Write, MultiEdit and NotebookEdit are `edit`. A Bash or PowerShell command that writes files (redirection `>`/`>>`, heredoc, `tee`, `sed -i`, `cp`, `mv`, `Set-Content`, `Add-Content`, `Out-File`, `New-Item`) is also `edit`; other commands are `bash`. Agent, Task and Workflow calls are `agent`; Read, Grep, Glob and LS are `read`; any other tool is `other`.

**Gate flow.** For a gated event the cheap precheck model first gets the rule headings and the proposed action; a `clean` answer passes the action without asking the main model. Otherwise the teacher model returns `pass` or `hold` with every violated rule. Rules you mastered (section 6) and files that reached `maxHolds` are let through, and their violations come back as notes (verdict `note`).

## 5. Options of the mod

| Option | Default | Meaning |
| --- | --- | --- |
| `model` | `sonnet` | Model alias or id the teacher judges and reviews with. |
| `precheckModel` | `haiku` | Cheap model that screens a gated action first. An empty value disables the precheck, so every gated action goes to `model`. |
| `profilesDir` | `.work/agentic-teacher` | Folder under the project root with the profiles; the log lives in its `log/` subfolder. |
| `maxHolds` | `3` | How often the teacher may hold edits to one file per profile in a session before it lets the edit through with a note. |
| `masterAfter` | `3` | Passes in a row on a file after a hold there before the held rule counts as mastered. |
| `mode` | empty | Empty uses each profile's `mode`; `socratic` forces socratic mode for all profiles. |

Show the current values:

```bash
claude plugin configure agentic-teacher-plugin@agentic-teacher
```

Save values by piping a JSON object of strings (options you leave out keep their values):

```bash
echo '{"model":"opus","masterAfter":"5"}' | claude plugin configure agentic-teacher-plugin@agentic-teacher --values-stdin
```

You can also run `/plugin` in a session and configure it there, or pass `--config KEY=VALUE` on `claude plugin install`. Changes apply to the next session. The extension reads the fixed folder `.work/agentic-teacher`; keep the default `profilesDir` when you use the extension.

## 6. Logs, feedback and progress

Everything the mod and the extension write lives in `.work/agentic-teacher/log/`:

| File | Written by | Content |
| --- | --- | --- |
| `<sessionId>.jsonl` | mod | One line per gate verdict (`pass`, `hold`, `note`, or `unjudged` when the teacher model gave no usable answer: the edit goes through but does not count as a pass; with violations, Source, mode and precheck) and per turn-end review. |
| `progress.json` | mod, after every gate verdict | Per profile and rule: `holds`, `passesSinceHold`, `mastered`. The mod also keeps it in its own store, so progress survives across sessions on the learner's machine. |
| `feedback.jsonl` | extension, one line per Agree or Disagree press | Which correction (session, entry time, kind, index), the verdict and an optional comment. |

On a hold for a rule its `holds` goes up, its passes reset and it loses mastery. Every pass of the profile adds one pass to each rule that was held before; at `masterAfter` passes the rule is mastered and the teacher is told to report it as a note instead of holding it. The latest 20 Disagree lines per profile are sent to the teacher as "REJECTED BEFORE (do not repeat these corrections)", with the original note and your comment.

The folder is gitignored (`**/.work/agentic-teacher/log/`) because it is personal: it holds one learner's session history, the proposed code of every held action, their feedback and their progress. Committing it would mix learners' progress, leak work in progress and make every session produce a diff. Course authors collect feedback files from learners deliberately when they tune profiles.

## 7. For course authors: eval suite and profile drafts

Both tools run from the root of the course repository, the folder with `labs/` and `.work/agentic-teacher/`.

**Eval suite** (`tools/teacher-eval`). For every lab with an `eval.json`, a headless Claude Code session does the lab, starting with the wrong practices on purpose, and follows the teacher until it has no objection. The script scores the session log: expected rules held, missed holds, false holds, the final verdict of each output file, sent characters, cost and turns.

```bash
node <path-to>/agentic-teacher/tools/teacher-eval/run-eval.mjs                     # all labs with eval.json
node <path-to>/agentic-teacher/tools/teacher-eval/run-eval.mjs --labs <lab> --parallel 1
node <path-to>/agentic-teacher/tools/teacher-eval/run-eval.mjs --dry-run           # print the plan, change nothing
```

Options: `--mod <dir>` (the mod checkout, loaded with `--plugin-dir`), `--labs <a,b>`, `--model <student model>`, `--parallel <n>`. A lab's `eval.json` lists its `outputs`, the `wrong` practices to start with, `expectHolds` (exact rule headings) and `maxFalseHolds`. Results go to `results/` beside the tool (gitignored); the exit code is 1 when a lab misses an expected hold or has too many false holds. See `tools/teacher-eval/README.md`.

**Profile drafts** (`tools/teacher-profile-draft`). Drafts a profile with 5 to 8 rules, each with a `Source:` line, from one course module (title, knowledge text, slide narration, lab markdown):

```bash
node <path-to>/agentic-teacher/tools/teacher-profile-draft/draft-profile.mjs <class folder | class-metadata.json> <module id> [--out <path>]
```

The draft is written to `.work/agentic-teacher/<module-slug>.draft.md` and has no effect until you review it, narrow `applies` (the draft says `labs/**`) and rename it to `<name>.md`. Then add the lab to the eval suite and run it. See `tools/teacher-profile-draft/README.md`.

## 8. Troubleshooting

**The mod does not load.** Run `claude plugin list` and check that `agentic-teacher-plugin@agentic-teacher` is installed and enabled for this scope. Plugins load at session start, so start a new session after installing or updating. With `--plugin-dir`, the path must point at the `agentic-teacher-plugin` folder that contains `.claude-plugin/plugin.json`. The teacher only becomes active when `<profilesDir>` exists in the project root and holds at least one `.md` file with front matter; Claude Code must be started in the repository root (the session root is where it looks).

**No holds.** Check in order:

- The event kind is in the profile's `gate` (usually `edit`) and in `watch`. A kind that is only watched is reviewed at turn end and produces notes, never holds.
- The path matches `applies`. Globs are matched against the path relative to the session root; a file outside the repository, or outside every `applies` glob, is not judged by that profile.
- File writes through Bash or PowerShell count as `edit` only when the command matches the write patterns above (redirection, heredoc, `tee`, `sed -i`, `cp`, `mv`, `Set-Content` and similar). The paths are the redirect and `tee` targets first (with `$VAR` expanded from assignments in the same command), then other words that contain a `/` or `\`. A path that matches no profile's `applies` reaches only profiles already active in the session and profiles with an empty `applies`.
- The precheck answered `clean` (log line with `"precheck":"clean"`). Set `precheckModel` to empty to send every gated action to the main model.
- The rule is mastered (check icon in the Progress view) or the file reached `maxHolds`: violations then arrive as notes (verdict `note`).

**The log folder is missing.** The mod creates `.work/agentic-teacher/log/` with the first gate verdict or review. No folder means no gated or watched event matched a profile yet, or the mod is not loaded (see above). The extension's Corrections view then shows a welcome text with a link to the walkthrough. If you changed `profilesDir`, the log is under that folder and the extension does not see it.

**The extension shows nothing.** It activates only when the workspace root contains `.work/agentic-teacher`. Open the repository root as the VS Code workspace folder, not a subfolder.
