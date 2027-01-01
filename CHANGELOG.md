# Changelog

All notable changes to **Class Teacher** are documented in this file.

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
