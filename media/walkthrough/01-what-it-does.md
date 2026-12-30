![Class Teacher](../logo.jpg)

# What the teacher does

The **agentic-teacher** mod adds a teacher to your Claude Code session. It reads the teaching rules of your repository and checks what the agent does against them:

- **Gate**: before a gated action runs (usually an edit), the teacher judges it. When it breaks a rule, the edit is **held** and the agent is told which rules it broke, with each rule's source, and asked to rewrite it.
- **Review**: watched actions are collected and reviewed at the end of a turn. Findings come back as **notes** the agent sees before it continues.
- **Progress**: after enough passes in a row, a rule counts as **mastered**; its violations become notes instead of holds.

This extension does no judging. It reads the mod's log and shows the corrections, the profiles and your progress, and records your Agree or Disagree feedback.
