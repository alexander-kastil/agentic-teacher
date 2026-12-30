![Class Teacher](../icon.png)

# Run a lab and watch holds

Open the lab in Claude Code and work through it as usual. When an edit breaks a rule:

1. The mod holds the edit and tells the agent every rule it broke, with the rule's source.
2. In `socratic` mode the agent first has to say in one sentence why each change is wrong.
3. The agent rewrites the change and tries again.

Each Claude Code session gets a node in the **Corrections** view with its counts (held, notes, passed). The view refreshes by itself while the mod writes to `.work/agentic-teacher/log/`. The status bar shows the totals for the workspace.
