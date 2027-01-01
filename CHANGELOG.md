# Changelog

All notable changes to **Class Teacher** are documented in this file.

## [0.5.1] - 2027-01-01

### Changed
- The README says what the extension does today and shows My Learnings.

### Fixed
- Links in downloaded guides lead to the guide, file or folder in the download. A link to something the class does not hand out keeps its words.
- Images of the guides are downloaded with them.
- Two labs or demos of a module with the same name no longer overwrite each other.
- Links in the readmes of starter and solution folders that lead out of the folder are adapted too.

## [0.5.0] - 2027-01-01

### Added
- **My Learnings** opens as a page in the editor, from the status bar, the title bar of the Classes view or the Command Palette. It shows your classes as cards, and your name with **Sign Out** on top.
- **Class and module pages**: a class opens with its description and module cards. A module opens with its teaching as one text, and a navigation on the left lists the teachings, demos and labs of the class. The navigation collapses to icons with Alt+Shift+B.
- **Guides** for demos and labs in the same page, with images, drawn Mermaid diagrams and a copy button on every code block.
- **Class Teacher: Connect with Code** signs in with a one-time code from the page of a class, without an invitation. The class opens in My Learnings.
- Starter and solution of a demo or lab download together in one step.

### Changed
- The Classes view groups a module into demos and labs, numbers them and puts the download on each entry. A click opens the guide in My Learnings.
- The status bar entry opens My Learnings.

### Fixed
- A download no longer creates a folder inside a folder of the same name.
- Every level of a downloaded class shows as its own row in the Explorer. An empty `.gitkeep` marks folders that hold only one other folder.

## [0.4.0] - 2027-01-01

### Changed
- The extension id is now `integrations-at.class-teacher` (before: `integrations-at.agentic-teacher`).

### Added
- **Class Teacher: Add Invitation Link** signs a guest in with the link from an invitation, or adds it to the guest account.
- **My Learnings** view for guests, which also lists modules bought on their own, quizzes and instructions.

### Fixed
- Downloads no longer overwrite the learner's own files: one question lists the files that differ (**Keep My Files** or **Replace**), and a failed download leaves nothing behind.
- The teacher eval deletes only inside the lab folder.
- A teacher reply without a usable verdict no longer counts as a pass.

## [0.3.0] - 2026-12-30

### Added
- **Classes** view in the Class Teacher sidebar to browse classes, modules, demos, labs, and demo/lab assets from a Class Builder server.
- User sign-in (`Class Teacher: Sign In` / `Sign Out`) supporting browser OAuth (PKCE), guest email/phone code, guest invitation code, local account MFA, and local dev servers, stored in VS Code SecretStorage.
- Download and extract commands for full classes, modules, single demos and labs (guide + assets), individual assets, and all demo & lab assets directly into the workspace.
- Setting `agenticTeacher.serverUrl` to configure the Class Builder server address.

### Fixed
- Updated repository metadata, Marketplace banner, and README image links.

## [0.2.0] - 2026-12-20

### Added
- Multi-violation holds, rule `Source:` lines, `socratic` mode, precheck status, and gate notes (`verdict: "note"`).
- **Progress** view backed by `.work/agentic-teacher/log/progress.json`.
- **Get started with Class Teacher** walkthrough and welcome view.
