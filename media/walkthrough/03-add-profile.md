![Class Teacher](../icon.png)

# Add a teacher profile

A profile is one Markdown file in `.work/agentic-teacher/<name>.md` at the root of the repository:

```markdown
---
name: clean-code
applies: src/**/*.ts
watch: prompt, edit
gate: edit
mode: direct
---

## No any types

Use explicit types instead of `any`.
Source: TypeScript handbook, Everyday Types
```

- `applies`: comma separated globs of the files the profile covers.
- `watch`: what the teacher sees (`prompt`, `edit`, `bash`, `agent`, `read`, `other`).
- `gate`: the kinds the teacher may hold, usually `edit`.
- `mode`: `direct` (default) or `socratic`.
- Every `## heading` is a rule; a `Source:` line names where the rule comes from.

`README.md` and files ending in `.draft.md` are not loaded.
