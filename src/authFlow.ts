import * as crypto from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as vscode from "vscode";
import { ClassBuilderClient, HttpError, StoredSession, normalizeServerUrl } from "./classClient";

const SESSION_SECRET_KEY = "agenticTeacher.session";
export const DEFAULT_SERVER_URL = "https://class-builder-mcp.integrations.at";
const OAUTH_TIMEOUT_MS = 180_000;

export class SessionManager {
  private cached: StoredSession | null | undefined = undefined;
  private readonly changed = new vscode.EventEmitter<StoredSession | null>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly context: vscode.ExtensionContext) {}

  configuredServerUrl(): string {
    const raw = vscode.workspace.getConfiguration("agenticTeacher").get<string>("serverUrl")?.trim();
    return raw || DEFAULT_SERVER_URL;
  }

  async getSession(): Promise<StoredSession | null> {
    if (this.cached !== undefined) return this.cached;
    const raw = await this.context.secrets.get(SESSION_SECRET_KEY);
    if (!raw) {
      this.cached = null;
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as StoredSession;
      if (parsed && typeof parsed.serverUrl === "string") {
        this.cached = parsed;
        return parsed;
      }
    } catch {}
    this.cached = null;
    return null;
  }

  async setSession(session: StoredSession | null): Promise<void> {
    this.cached = session;
    if (session) {
      await this.context.secrets.store(SESSION_SECRET_KEY, JSON.stringify(session));
    } else {
      await this.context.secrets.delete(SESSION_SECRET_KEY);
    }
    await vscode.commands.executeCommand("setContext", "agenticTeacher.signedIn", session !== null);
    this.changed.fire(session);
  }

  async getClient(): Promise<ClassBuilderClient | null> {
    const session = await this.getSession();
    if (!session) return null;
    return new ClassBuilderClient({
      session,
      onSessionUpdated: async (updated) => {
        await this.setSession(updated);
      },
    });
  }

  async signOut(): Promise<void> {
    await this.setSession(null);
  }

  async signIn(initialServerUrl?: string): Promise<StoredSession | null> {
    const existing = await this.getSession();
    const defaultUrl = initialServerUrl ?? existing?.serverUrl ?? this.configuredServerUrl();
    const enteredUrl =
      initialServerUrl ??
      (await vscode.window.showInputBox({
        title: "Class Builder Server",
        prompt: "Server URL",
        value: defaultUrl,
        ignoreFocusOut: true,
        validateInput: (v) => {
          try {
            normalizeServerUrl(v);
            return null;
          } catch (err) {
            return err instanceof Error ? err.message : "Invalid URL";
          }
        },
      }));
    if (!enteredUrl) return null;

    const serverUrl = normalizeServerUrl(enteredUrl);
    await vscode.workspace.getConfiguration("agenticTeacher").update("serverUrl", serverUrl, vscode.ConfigurationTarget.Global);

    // Probe unauthenticated /api/auth/me first (succeeds on local dev servers with Auth:Enabled=false).
    const probe = new ClassBuilderClient({ session: { serverUrl, authMode: "none" } });
    try {
      const me = await probe.me();
      const session: StoredSession = { serverUrl, authMode: "none", userName: me.name, isGuest: me.isGuest };
      await this.setSession(session);
      return session;
    } catch (err) {
      if (!(err instanceof HttpError) || (err.status !== 401 && err.status !== 403)) {
        const msg = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`Could not reach ${serverUrl}: ${msg}`);
        return null;
      }
    }

    const oauthMeta = await probe.discoverOAuth().catch(() => null);
    const methods: Array<vscode.QuickPickItem & { mode: "oauth" | "guest" | "guestInvite" | "local" }> = [];
    if (oauthMeta) {
      methods.push({
        label: "Browser sign-in (OAuth)",
        description: "Microsoft or local account",
        mode: "oauth",
      });
    }
    methods.push(
      {
        label: "Guest sign-in (email or phone code)",
        description: "Learner or invited guest",
        mode: "guest",
      },
      {
        label: "Guest invitation code",
        description: "One-time email invitation code",
        mode: "guestInvite",
      },
      {
        label: "Account sign-in (username and password)",
        description: "Local account with email code",
        mode: "local",
      },
    );

    const chosen = await vscode.window.showQuickPick(methods, {
      title: "Sign In",
      placeHolder: "Select sign-in method",
      ignoreFocusOut: true,
    });
    if (!chosen) return null;

    try {
      let session: StoredSession | null = null;
      if (chosen.mode === "oauth" && oauthMeta) {
        session = await this.signInOAuth(serverUrl, oauthMeta);
      } else if (chosen.mode === "guest") {
        session = await this.signInGuestCode(serverUrl);
      } else if (chosen.mode === "guestInvite") {
        session = await this.signInGuestInvitation(serverUrl);
      } else if (chosen.mode === "local") {
        session = await this.signInLocal(serverUrl);
      }
      if (session) {
        await this.setSession(session);
      }
      return session;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`Sign-in failed: ${msg}`);
      return null;
    }
  }

  private async signInOAuth(
    serverUrl: string,
    meta: { authorization_endpoint: string; token_endpoint: string; registration_endpoint: string },
  ): Promise<StoredSession | null> {
    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const state = crypto.randomBytes(16).toString("base64url");

    const callback = await startLoopbackCallback(state);
    try {
      const anon = new ClassBuilderClient({ session: { serverUrl, authMode: "none" } });
      const { clientId } = await anon.registerOAuthClient(meta.registration_endpoint, callback.redirectUri, "VS Code Teacher");
      const authUrl = new URL(meta.authorization_endpoint);
      authUrl.searchParams.set("client_id", clientId);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("redirect_uri", callback.redirectUri);
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("code_challenge", challenge);
      authUrl.searchParams.set("code_challenge_method", "S256");

      await vscode.env.openExternal(vscode.Uri.parse(authUrl.toString()));

      const code = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Waiting for browser sign-in...", cancellable: true },
        (_, token) => callback.waitForCode(token),
      );
      if (!code) return null;

      const tokens = await anon.exchangeOAuthCode(meta.token_endpoint, {
        clientId,
        code,
        redirectUri: callback.redirectUri,
        codeVerifier: verifier,
      });

      const session: StoredSession = {
        serverUrl,
        authMode: "oauth",
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
        clientId,
      };
      const authed = new ClassBuilderClient({ session });
      try {
        const me = await authed.me();
        return { ...session, userName: me.name, isGuest: me.isGuest };
      } catch (err) {
        if (err instanceof HttpError && err.status === 401) {
          throw new Error("This token cannot access the REST API. Guest accounts should sign in with 'Guest sign-in (email or phone code)'.");
        }
        throw err;
      }
    } finally {
      callback.close();
    }
  }

  private async signInGuestCode(serverUrl: string): Promise<StoredSession | null> {
    const target = await vscode.window.showInputBox({
      title: "Guest Sign In",
      prompt: "Email address or phone number",
      ignoreFocusOut: true,
    });
    if (!target?.trim()) return null;

    const invitationCode = await vscode.window.showInputBox({
      title: "Guest Sign In",
      prompt: "Invitation code (optional, press Enter to skip)",
      ignoreFocusOut: true,
    });
    if (invitationCode === undefined) return null;

    const client = new ClassBuilderClient({ session: { serverUrl, authMode: "none" } });
    const challenge = await client.startGuestSignIn(target.trim(), invitationCode);

    const code = await vscode.window.showInputBox({
      title: "Guest Sign In",
      prompt: `Verification code sent to ${challenge.target}`,
      ignoreFocusOut: true,
    });
    if (!code?.trim()) return null;

    const verified = await client.verifyGuestSignIn(challenge.challengeId, code.trim());
    const session: StoredSession = {
      serverUrl,
      authMode: "guest",
      accessToken: verified.token,
      expiresAt: verified.expiresAt,
      isGuest: true,
    };
    const me = await new ClassBuilderClient({ session }).me();
    return { ...session, userName: me.name, isGuest: me.isGuest };
  }

  private async signInGuestInvitation(serverUrl: string): Promise<StoredSession | null> {
    const inviteCode = await vscode.window.showInputBox({
      title: "Guest Invitation",
      prompt: "Invitation code",
      ignoreFocusOut: true,
    });
    if (!inviteCode?.trim()) return null;

    const client = new ClassBuilderClient({ session: { serverUrl, authMode: "none" } });
    const redeemed = await client.redeemGuestInvitation(inviteCode.trim());
    const session: StoredSession = {
      serverUrl,
      authMode: "guest",
      accessToken: redeemed.token,
      expiresAt: redeemed.expiresAt,
      isGuest: true,
    };
    const me = await new ClassBuilderClient({ session }).me();
    return { ...session, userName: me.name, isGuest: me.isGuest };
  }

  private async signInLocal(serverUrl: string): Promise<StoredSession | null> {
    const username = await vscode.window.showInputBox({
      title: "Account Sign In",
      prompt: "Username",
      ignoreFocusOut: true,
    });
    if (!username?.trim()) return null;

    const password = await vscode.window.showInputBox({
      title: "Account Sign In",
      prompt: "Password",
      password: true,
      ignoreFocusOut: true,
    });
    if (!password) return null;

    const client = new ClassBuilderClient({ session: { serverUrl, authMode: "none" } });
    const mfa = await client.loginLocal(username.trim(), password);

    const code = await vscode.window.showInputBox({
      title: "Account Sign In",
      prompt: `Verification code sent to ${mfa.maskedEmail}`,
      ignoreFocusOut: true,
    });
    if (!code?.trim()) return null;

    const verified = await client.verifyLocalLogin(mfa.challengeId, code.trim());
    const session: StoredSession = {
      serverUrl,
      authMode: "local",
      accessToken: verified.token,
      expiresAt: verified.expiresAt,
      isGuest: false,
    };
    const me = await new ClassBuilderClient({ session }).me();
    return { ...session, userName: me.name, isGuest: me.isGuest };
  }
}

interface LoopbackHandle {
  redirectUri: string;
  waitForCode(cancelToken: vscode.CancellationToken): Promise<string | null>;
  close(): void;
}

async function startLoopbackCallback(expectedState: string): Promise<LoopbackHandle> {
  let resolveCode!: (code: string | null) => void;
  let rejectCode!: (err: Error) => void;
  let settled = false;
  const codePromise = new Promise<string | null>((resolve, reject) => {
    resolveCode = (v) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    rejectCode = (e) => {
      if (!settled) {
        settled = true;
        reject(e);
      }
    };
  });

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    if (parsed.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const err = parsed.searchParams.get("error");
    const errDesc = parsed.searchParams.get("error_description");
    const state = parsed.searchParams.get("state");
    const code = parsed.searchParams.get("code");

    if (err) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end("<!doctype html><html><body><p>Sign-in cancelled. You can close this tab.</p></body></html>");
      rejectCode(new Error(errDesc || err));
      return;
    }
    if (!code || state !== expectedState) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" }).end("<!doctype html><html><body><p>Invalid sign-in callback.</p></body></html>");
      rejectCode(new Error("Sign-in state mismatch."));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end("<!doctype html><html><body><p>Signed in. You can close this tab.</p></body></html>");
    resolveCode(code);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}/callback`;

  return {
    redirectUri,
    waitForCode(cancelToken: vscode.CancellationToken): Promise<string | null> {
      const timer = setTimeout(() => rejectCode(new Error("Sign-in timed out.")), OAUTH_TIMEOUT_MS);
      const disp = cancelToken.onCancellationRequested(() => resolveCode(null));
      return codePromise.finally(() => {
        clearTimeout(timer);
        disp.dispose();
      });
    },
    close() {
      try {
        server.close();
      } catch {}
    },
  };
}
