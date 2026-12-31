// Invitation links of the Class Builder web app. No vscode import: unit-testable with node:test.

/** The web app and the server behind it, as in class-builder-ui's environments/hosts.ts; the last pair is the local dev setup. */
export const APP_SERVERS: Record<string, string> = {
  "https://class-builder.app": "https://class-builder-mcp.integrations.at",
  "https://next.class-builder.app": "https://next.class-builder-mcp.integrations.at",
  "http://localhost:4200": "http://localhost:5056",
};

/** A page of the web app in front of a server; undefined for a server that has none here. */
export function appPage(serverUrl: string, page: string): string | undefined {
  const app = Object.keys(APP_SERVERS).find((origin) => APP_SERVERS[origin] === serverUrl);
  return app && `${app}${page}`;
}

export interface InvitationLink {
  serverUrl: string;
  code: string;
}

/** Reads `https://class-builder.app/einladung#<code>`. Throws for everything else, so a code never goes to an unknown host. */
export function parseInvitationLink(raw: string): InvitationLink {
  const url = URL.canParse(raw.trim()) ? new URL(raw.trim()) : undefined;
  const serverUrl = url && Object.hasOwn(APP_SERVERS, url.origin) ? APP_SERVERS[url.origin] : undefined;
  if (!url || !serverUrl) throw new Error("Paste the whole link, it starts with https://class-builder.app/einladung#");
  const page = url.pathname.replace(/\/+$/, "");
  if (page === "/open") throw new Error("This is a group link. Open it in your browser.");
  const code = url.hash.slice(1).trim();
  if (page !== "/einladung" || !/^[\w-]+$/.test(code)) throw new Error("This is not an invitation link.");
  return { serverUrl, code };
}
