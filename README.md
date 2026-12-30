# Class Teacher for VS Code

Browse and download [Class Builder](https://class-builder.app) classes, modules, demos, labs, and demo/lab assets directly into your workspace, and review corrections, profiles, and rule mastery from the `agentic-teacher` Claude Code mod.

![Class Teacher in VS Code showing Classes, Corrections, and Progress views](docs/images/class-teacher-main.png)

## Quick start

1. Open the Extensions view (`Ctrl+Shift+X`), search for **Class Teacher**, and click **Install**, or run:

```bash
code --install-extension integrations-at.agentic-teacher
```

2. Open the **Class Teacher** icon in the activity bar.
3. In the **Classes** view, click **Sign In**, enter your Class Builder server URL (defaults to `https://class-builder-mcp.integrations.at`), and sign in with your account (browser OAuth, guest email/phone code, guest invitation code, or local account MFA).
4. Expand any class to browse its modules, demos, labs, and starter/solution assets, and click the download icon to extract them straight into your workspace.

> Requires VS Code 1.100 or newer. Read the [setup guide](GUIDE.md) for configuring the `agentic-teacher` Claude Code mod and teacher profiles.

## What it shows

The **Class Teacher** activity bar container opens four views:

- **Classes**: connects to your Class Builder server (`agenticTeacher.serverUrl`) with user sign-in stored in VS Code SecretStorage. Lists every class visible to your account (`Course → Module → Demo / Lab → Asset`). Inline buttons and commands download and extract a whole class, a module, a single demo or lab (markdown guide + starter/solution/file assets), an individual asset, or all demo & lab assets directly into your workspace.
- **Corrections**: one node per Claude Code session, newest first, with counts (`held`, `notes`, `passed`). Under it, every hold, every gate note (verdict `note`: a mastered rule or past `maxHolds`, let through) and every review note. Passes are counted but not listed. A hold that broke several rules shows `+N more` and expands into one child per rule with its `Source`. Clicking an entry with a path opens that file. The thumbs up and thumbs down buttons record your verdict; Disagree asks for an optional comment (Enter skips it, Escape cancels). The right-click menu has **Show Correction**.
- **Profiles**: every profile file in `.work/agentic-teacher/` (`README.md` and `*.draft.md` excluded) with its `## rule` headings as children. Clicking a rule opens the file at that heading.
- **Progress**: reads `.work/agentic-teacher/log/progress.json`. One node per profile (`N of M mastered`), under it every rule with its holds and passes since the last hold; a check icon marks a mastered rule.

The status bar shows `Teacher: <holds> held · <notes> notes` for the workspace; clicking it focuses the Corrections view.

## Commands

| Command | Action |
| --- | --- |
| **Class Teacher: Sign In** | Connect to a Class Builder server (OAuth browser, guest email/phone code, invitation code, local MFA, or local dev server) |
| **Class Teacher: Sign Out** | Clear the stored session from VS Code SecretStorage |
| **Class Teacher: Refresh Classes** | Reload classes, modules, demos, labs, and assets from the server |
| **Class Teacher: Download Class** | Download and extract a full class (including demo and lab assets) into the workspace |
| **Class Teacher: Download Demo & Lab Assets** | Download and extract all demo and lab assets of a class |
| **Class Teacher: Download Module** | Download a module's knowledge markdown, demos, labs, and assets |
| **Class Teacher: Download Demo** | Download a demo guide (`README.md`) and extract its assets |
| **Class Teacher: Download Lab** | Download a lab guide (`README.md`) and extract its starter/solution assets |
| **Class Teacher: Show Correction** | Open a read-only panel with all violations, `Source` lines, mode, precheck, and held action |
| **Class Teacher: Open Welcome** | Open the **Get started with Class Teacher** walkthrough |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `agenticTeacher.serverUrl` | `https://class-builder-mcp.integrations.at` | Base URL of the Class Builder server |

## Mod files read locally

Written by the `agentic-teacher` Claude Code mod under the workspace root:

- `.work/agentic-teacher/<profile>.md`: front matter (`name`, `applies`, `watch`, `gate`, `mode`) followed by `## <rule>` sections; a `Source: <text>` line inside a section names that rule's source.
- `.work/agentic-teacher/log/<sessionId>.jsonl`: one JSON object per line (`gate` and `review` entries). Malformed lines are skipped.
- `.work/agentic-teacher/log/progress.json`: per-profile rule holds, passes since hold, and mastery status.
- `.work/agentic-teacher/log/feedback.jsonl`: append-only log of Agree / Disagree verdicts recorded from the Corrections view; the latest line per correction wins.

## License

MIT. See [LICENSE](LICENSE).

<a href="https://class-builder.app"><img src="https://class-builder.app/class-builder-brand-lockup-gold-on-dark-470x144.webp" alt="Class Builder" width="160"></a>
