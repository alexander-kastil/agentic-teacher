import { defineConfig } from "@vscode/test-cli";
import { cpSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

// Run against a fresh copy of the fixture workspace so the Agree test never writes into the fixtures.
const here = dirname(fileURLToPath(import.meta.url));
const workspace = join(here, ".vscode-test", "workspace-run");
rmSync(workspace, { recursive: true, force: true });
cpSync(join(here, "test", "fixtures", "workspace"), workspace, { recursive: true });

export default defineConfig({
  files: "out/test/integration/**/*.test.js",
  workspaceFolder: workspace,
  ...(process.env.VSCODE_EXECUTABLE_PATH ? { useInstallation: { fromPath: process.env.VSCODE_EXECUTABLE_PATH } } : {}),
  mocha: { ui: "bdd", timeout: 60000 },
  launchArgs: ["--disable-extensions"],
});
