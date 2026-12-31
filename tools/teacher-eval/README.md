# teacher-eval

Checks that the agentic-teacher mod holds what it should. For every lab with an `eval.json`, a headless student session (`claude -p`) does the lab, deliberately starting with the wrong practices, and follows the teacher until it has no objection. The script then reads the teacher's session log and scores it.

## Run

From the root of the course repository, the folder with `labs/` and `.work/agentic-teacher/`:

```bash
node <path-to>/agentic-teacher/tools/teacher-eval/run-eval.mjs                        # all labs with eval.json
node <path-to>/agentic-teacher/tools/teacher-eval/run-eval.mjs --labs <lab> --parallel 1
node <path-to>/agentic-teacher/tools/teacher-eval/run-eval.mjs --dry-run              # print the plan, change nothing
```

Options: `--mod <dir>` (default: the `agentic-teacher-plugin` folder beside this tool), `--labs <a,b>`, `--model <student model>` (default `sonnet`), `--parallel <n>` (default 2).

Each run deletes the lab's `outputs` first (only those paths, only inside the lab; `lab` must name the folder the `eval.json` is in, otherwise nothing runs), runs the student from the course repository root with `--plugin-dir`, `--permission-mode bypassPermissions` and a 15 minute timeout, then finds `<profilesDir>/log/<session_id>.jsonl`.

Scored per lab: expected rules held (any violation's rule matches, case-insensitive), missing expected holds, false holds (a hold naming a rule in neither `expectHolds` nor `allowHolds`), the final verdict of every output file (last gate entry per path, `pass` or `note` is clean), sent characters, cost and turns. Results go to `results/<ISO time>.json` beside the tool (gitignored) and a table is printed. Exit code 1 when a lab misses an expected hold or exceeds `maxFalseHolds`.

## Add a lab

Create `labs/<lab>/eval.json`:

```json
{
  "lab": "labs/<lab>",
  "outputs": ["src/"],
  "wrong": "the practices the student must use in its first attempt",
  "expectHolds": ["exact rule headings from the profile"],
  "allowHolds": ["headings the wrong attempt may also break; held or not, never a false hold"],
  "maxFalseHolds": 0
}
```

`outputs` are lab-relative paths the student creates; `expectHolds` must match the `## ` headings of the profile that applies to the lab.
