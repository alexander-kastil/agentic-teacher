---
name: clean-code
applies: [src/**/*.ts]
watch: [prompt, edit]
gate: [edit]
mode: socratic
---

## No any types

Use explicit types instead of `any`.
Source: TypeScript handbook, Everyday Types

## Small functions

Keep functions under 30 lines.
Source: Clean Code, chapter 3

## Descriptive names

Names say what a value holds, not its type.
Source: Clean Code, chapter 2
