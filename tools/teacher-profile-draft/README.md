# teacher-profile-draft

Drafts a teacher profile for one course module. The script builds a prompt from the module's title, knowledge file, slide titles with their narration files and lab guides (read from the pointers of `class-metadata.json`) (each capped), asks `claude -p --model sonnet` with no tools for 5 to 8 rules with a `Source:` line each, and writes the result in profile form.

## Run

From the root of the course repository, the folder with `.work/agentic-teacher/`:

```bash
node <path-to>/agentic-teacher/tools/teacher-profile-draft/draft-profile.mjs <class folder | class-metadata.json> <module id> [--out <path>]
```

Default output: `.work/agentic-teacher/<module-slug>.draft.md`. The mod does not load `*.draft.md`, so the draft has no effect until a human reviews it, narrows `applies` (the draft says `labs/**`) and renames it to `<name>.md`.

The script prints the rule headings and checks the shape (front matter, 5 to 8 rules, a `Source:` line in every rule). Exit code 1 when the check fails (the file is still written), 2 on an error.
