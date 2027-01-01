# Class Teacher for VS Code

Browse [Class Builder](https://class-builder.app) classes, unpack demos, labs, and starter or solution assets straight into your workspace, and review rule holds, notes, and mastery progress from the `agentic-teacher` Claude Code mod right in the activity bar.

![My Learnings with the classes as cards](docs/images/my-learnings-classes.png)

## Quick start

1. Open the Extensions view (`Ctrl+Shift+X`), search for **Class Teacher**, and click **Install**, or run:

```bash
code --install-extension integrations-at.class-teacher
```

2. Click the **Class Teacher** icon in the activity bar.
3. In the **Classes** view, click **Sign In**, confirm your Class Builder server URL (defaults to `https://class-builder-mcp.integrations.at`), and authenticate with your account: browser OAuth (PKCE), guest email or phone code, a guest invitation code, or a local account with email MFA. Local dev servers without auth connect directly. Invited to a class? Click **Add Invitation Link** and paste the link; it brings the server URL with it.
4. Expand any class to browse its modules, demos, labs, and assets, then click the download icon to extract them ready to edit in your workspace.

You can also start on [class-builder.app](https://class-builder.app): the **Connect** button on a class page gives a one-time code. Run **Class Teacher: Connect with Code** and paste it, and the class opens in **My Learnings** without an invitation.

> Requires VS Code 1.100 or newer. Read the [setup guide](GUIDE.md) to install the `agentic-teacher` Claude Code mod and author teacher profiles.

## Class Builder, SCORM, and VS Code

[Class Builder](https://class-builder.app) is the platform where technical courses and online teachings are authored, hosted, and delivered. Different learning environments need different parts of a course, so Class Builder serves the same course across three delivery paths:

| Delivery path | Format | What it carries | Where it runs |
| --- | --- | --- | --- |
| **LMS (SCORM)** | SCORM 1.2 or SCORM 2004 (3rd Edition) ZIP (up to 500 MB) | Standalone web player, rendered slides, narration films, and an optional graded quiz (75% pass mark) | Any SCORM-compatible LMS |
| **Web player & MCP** | Class Builder web app and MCP server | Teleprompter playback, interactive quizzes, setup guides, labs, demos, and personal cloud sync or ZIP download | Browser and MCP clients |
| **VS Code (Class Teacher)** | Extracted workspace files | Full classes, modules, demo and lab markdown guides, and starter, solution, and file assets unpacked ready to edit | VS Code |

SCORM packages from Class Builder deliberately leave out hands-on labs, demos, and code assets so LMS imports stay self-contained around slides, narration, and graded assessments. **Class Teacher** handles the coding side of the same course inside VS Code: participants pull down the labs, demos, and starter or solution assets visible to their account and work on real code while the `agentic-teacher` mod checks edits against the course's rules.

When you run **Download Class**, the extension fetches the full course export (`GET /api/courses/{id}/export`, including `class-builder-course.json`, `class-builder-mapping.json`, guides, slides, and assets) if your account holds technical edit rights and unpacks nested demo and lab asset archives directly into their repository paths beside the guides; otherwise it assembles the class from the course, module, setup, lab, demo, and asset endpoints visible to your account.

Links and images in the downloaded guides work: a link leads to the guide, file or folder in the download, and the images are downloaded with the guides. A link to something the class does not hand out keeps its words.

## Views

The **Class Teacher** activity bar container opens four views:

- **Classes**: lists every course visible to your signed-in account (`Course > Module > Demos / Labs`), with sessions kept in VS Code SecretStorage. A module groups its entries into numbered demos and labs, and a click on a module, demo or lab opens it in **My Learnings**. Inline download icons unpack a whole class, a module, or the files of a demo or lab into your workspace, with starter and solution in one step. **Download all class assets** below a module takes every demo and lab asset of the class. A download never replaces your own files without asking. For a guest the view is titled **My Learnings** and also lists modules bought on their own, quizzes and instructions; a quiz or an instruction opens in the browser.
- **Corrections**: a correction is a rule hold or review note from a Claude Code session, linked to the file it names. Each session appears newest first with counts (`held`, `notes`, `passed`), listing holds, gate notes (verdict `note` for a mastered rule or a file past `maxHolds`), and review notes. A multi-rule hold shows `+N more` and expands into one child per rule with its `Source`. Click an entry to open its file, use thumbs up (**Agree**) or thumbs down (**Disagree**, with optional comment) to record feedback, or right-click and choose **Show Correction** for the full detail panel.
- **Profiles**: lists every profile file in `.work/agentic-teacher/` (`README.md` and `*.draft.md` excluded) with its `## rule` headings as children. Click a rule to jump straight to that heading.
- **Progress**: reads `.work/agentic-teacher/log/progress.json`, grouping rules by profile (`N of M mastered`) with hold counts, passes since the last hold, and a check icon once mastered.

**My Learnings** is a page in the editor. Open it from the status bar, the title bar of the Classes view or the Command Palette. It shows your classes as cards, with your name and **Sign Out** on top.

A class opens with its description, its setup guides and a card for every module, and for a class with a quiz a card that opens the quiz in the browser.

![The page of a class in My Learnings](docs/images/my-learnings-class.png)

A module opens with its teaching as one text. The navigation on its left lists the teachings of the class and the demos and labs of the module, with the downloads of each demo and lab, and collapses to icons with Alt+Shift+B. Demo and lab guides open beside it, with images, Mermaid diagrams and a copy button on every code block.

![A lab guide in My Learnings](docs/images/my-learnings-guide.png)

The status bar shows `Teacher: <holds> held · <notes> notes` for the open workspace; clicking it opens **My Learnings**.

## Commands

| Command | Action |
| --- | --- |
| **Class Teacher: Sign In** | Connect to a Class Builder server and store the session in SecretStorage |
| **Class Teacher: Add Invitation Link** | Paste the link from an invitation to sign in with it, or to add it to your guest account |
| **Class Teacher: Connect with Code** | Sign in with the one-time code of the **Connect** button on a class page, without an invitation |
| **Class Teacher: Sign Out** | Clear the stored session |
| **Class Teacher: My Learnings** | Open your classes, teachings and guides as a page in the editor |
| **Class Teacher: Refresh Classes** | Reload classes, modules, demos, labs, and assets |
| **Class Teacher: Download Class** | Download and extract a full class with unpacked demo and lab assets |
| **Class Teacher: Download Demo & Lab Assets** | Download and extract all demo and lab assets of a class |
| **Class Teacher: Download Module** | Download a module's knowledge markdown, demos, labs, and assets |
| **Class Teacher: Download Demo** | Download a demo guide (`README.md`) and extract its assets |
| **Class Teacher: Download Lab** | Download a lab guide (`README.md`) and extract its starter and solution assets |
| **Class Teacher: Show Correction** | Open a read-only panel with all violations, `Source` lines, mode, precheck result, and held action |
| **Class Teacher: Open Welcome** | Open the **Get started with Class Teacher** walkthrough |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `agenticTeacher.serverUrl` | `https://class-builder-mcp.integrations.at` | Base URL of the Class Builder server. Signing in or adding an invitation link sets it |

## Local mod files

Written by the `agentic-teacher` Claude Code mod under the workspace root:

- `.work/agentic-teacher/<profile>.md`: front matter (`name`, `applies`, `watch`, `gate`, `mode`) followed by `## <rule>` sections; a `Source: <text>` line inside a section names the rule's source.
- `.work/agentic-teacher/log/<sessionId>.jsonl`: one JSON object per line (`gate` and `review` entries). Malformed lines are skipped.
- `.work/agentic-teacher/log/progress.json`: per-profile rule holds, passes since hold, and mastery flags.
- `.work/agentic-teacher/log/feedback.jsonl`: append-only log of Agree and Disagree verdicts from **Corrections**; the latest line per correction wins and is fed back to the mod.

## License

MIT. See [LICENSE](LICENSE).

<a href="https://class-builder.app"><img src="https://class-builder.app/class-builder-brand-lockup-gold-on-dark-470x144.webp" alt="Class Builder" width="160"></a>
