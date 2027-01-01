// One-time codes of the class page's "Connect VS Code". No vscode import: unit-testable with node:test.
import { APP_SERVERS } from "./invitationLink";

/** The first letter of a code names the server that made it. */
const SERVERS: Record<string, string> = {
  L: APP_SERVERS["http://localhost:4200"],
  B: APP_SERVERS["https://next.class-builder.app"],
  G: APP_SERVERS["https://class-builder.app"],
};

export interface ConnectCode {
  serverUrl: string;
  code: string;
}

/** Reads `G-XXXX-XXXX-XXXX`. Throws for everything else, so a code never goes to an unknown host. */
export function parseConnectCode(raw: string): ConnectCode {
  const match = /^([LBG])([A-HJ-NP-Z2-9]{4})([A-HJ-NP-Z2-9]{4})([A-HJ-NP-Z2-9]{4})$/.exec(raw.replace(/[-\s]/g, "").toUpperCase());
  if (!match) throw new Error("This is not a connection code.");
  return { serverUrl: SERVERS[match[1]], code: match.slice(1).join("-") };
}
