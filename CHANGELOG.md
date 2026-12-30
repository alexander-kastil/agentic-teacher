# Changelog

All notable changes to **Class Teacher** are documented in this file.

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
