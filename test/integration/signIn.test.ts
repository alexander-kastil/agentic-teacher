// The two ways in from outside: an invitation link and Connect with Code, against a stand-in for fetch.
import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import type { TeacherApi } from "../../src/extension";
import { activate, answer as respond, forgetServerUrl, replace, signIn, signOut } from "./helpers";

const server = "https://class-builder-mcp.integrations.at";
const config = () => vscode.workspace.getConfiguration("agenticTeacher");

/** Replaces fetch by a server that answers per route below `server`. */
const serve = (handler: (route: string, body: { code?: string; target?: string; refreshToken?: string }, init?: RequestInit) => Response) =>
  replace(globalThis, {
    fetch: (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      assert.ok(url.startsWith(`${server}/`), url);
      return handler(url.slice(server.length), init?.body ? JSON.parse(String(init.body)) : {}, init);
    }) as typeof globalThis.fetch,
  });

describe("signing in from outside", () => {
  let api: TeacherApi;

  before(async () => {
    api = await activate();
  });

  it("adds an invitation link: mailed, shared, used, joined to a guest, and asked before another account is left", async () => {
    const link = (code: string) => `https://class-builder.app/einladung#${code}`;
    const calls: string[] = [];
    const used = new Set<string>();
    const channels: Record<string, string> = { MAIL: "mail", MAIL2: "mail", LINK: "link" };
    const guest = { session: { token: "guest", expiresAt: "2099-01-01T00:00:00Z" } };
    let me = { name: "Guest", roles: [], permissions: [], isGuest: true };
    let meStatus = 200;

    const inputs: Array<string | undefined> = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    const infos: string[] = [];
    let answer: string | undefined;
    const dialogs = replace(vscode.window, {
      showInputBox: async () => inputs.shift(),
      showWarningMessage: async (message: string) => {
        warnings.push(message);
        return answer;
      },
      showErrorMessage: async (message: string) => void errors.push(message),
      showInformationMessage: async (message: string) => void infos.push(message),
    });
    const network = serve((route, body, init) => {
      if (init?.method === "POST") calls.push(`${route.replace("/api/", "")} ${body.target ?? ""} ${body.code ?? ""}`.replace(/ +/g, " ").trim());
      const live = body.code !== undefined && body.code in channels && !used.has(body.code);
      if (route === "/api/auth/me") return meStatus === 200 ? respond(200, me) : respond(meStatus);
      if (route === "/api/courses") return respond(200, []);
      if (route === "/api/guest/invitation") return live ? respond(200, { channel: channels[body.code!], itemKind: "course", itemTitle: "Demo Class" }) : respond(404);
      if (route === "/api/guest/redeem" || route === "/api/auth/guest/claim") {
        if (!live) return respond(404);
        if (channels[body.code!] === "link") return respond(409);
        used.add(body.code!);
        return route === "/api/guest/redeem" ? respond(200, guest) : new Response(null, { status: 204 });
      }
      if (route === "/api/guest/start") return body.target === "nobody" ? respond(400, { reason: "target" }) : respond(200, { challengeId: "ch1", channel: "mail", target: body.target });
      if (route === "/api/guest/verify") return body.code === "123456" ? respond(200, guest) : respond(401);
      return respond(404);
    });

    const add = async (code: string) => {
      calls.length = warnings.length = errors.length = infos.length = 0;
      return vscode.commands.executeCommand<{ serverUrl: string; authMode: string; isGuest: boolean } | null>("agenticTeacher.addInvitation", link(code));
    };
    try {
      await signOut();
      await forgetServerUrl();

      // Nothing is stored for a code that opens nothing.
      assert.equal(await add("GONE"), null);
      assert.equal(config().inspect("serverUrl")?.globalValue, undefined);

      assert.equal((await add("MAIL"))?.isGuest, true);
      assert.deepEqual(calls, ["guest/invitation MAIL", "guest/redeem MAIL"]);
      assert.equal(config().inspect("serverUrl")?.globalValue, server);

      // Another mailed code joins the signed-in guest, a shared link asks for the address.
      let refreshed = 0;
      const counting = api.classes.onDidChangeTreeData(() => refreshed++);
      assert.ok(await add("MAIL2"));
      counting.dispose();
      assert.deepEqual(calls, ["auth/guest/claim MAIL2"]);
      assert.deepEqual(infos, ["Invitation added."]);
      assert.equal(refreshed, 1, "the view shows what the code added, with the sign-in unchanged");
      inputs.push("me@example.com", "123456");
      assert.ok(await add("LINK"));
      assert.deepEqual(calls, ["auth/guest/claim LINK", "guest/invitation LINK", "guest/start me@example.com LINK", "guest/verify 123456"]);
      assert.deepEqual(warnings, []);

      // A code already used in the browser: back in with the address alone.
      await signOut();
      answer = "Sign In";
      inputs.push("me@example.com", "123456");
      assert.ok(await add("MAIL"));
      assert.deepEqual(calls, ["guest/invitation MAIL", "guest/start me@example.com", "guest/verify 123456"]);
      assert.deepEqual(infos, []);

      await signOut();
      inputs.push("nobody");
      assert.equal(await add("LINK"), null);
      assert.deepEqual(errors, ["Could not add the invitation: Enter a valid email address or phone number."]);

      // A typo in the code asks again for the same one, another start would be held back.
      inputs.push("me@example.com", "000000", "123456");
      assert.ok(await add("LINK"));
      assert.deepEqual(calls.slice(1), ["guest/start me@example.com LINK", "guest/verify 000000", "guest/verify 123456"]);

      // A code the server no longer takes ends after five tries.
      await signOut();
      errors.length = 0;
      inputs.push("me@example.com", ...Array(5).fill("000000"));
      assert.equal(await add("LINK"), null);
      assert.deepEqual(errors, ["Could not add the invitation: The verification code is not correct or no longer valid. Start again."]);

      // The code is spent once the server has taken it: the session stays without the name.
      await signOut();
      used.delete("MAIL");
      meStatus = 503;
      assert.equal((await add("MAIL"))?.isGuest, true);
      meStatus = 200;

      // Someone else's session is left only after a yes, and the code stays unspent until then.
      me = { ...me, name: "Teacher", isGuest: false };
      await signIn(server);
      used.delete("MAIL");
      answer = undefined;
      assert.equal(await add("MAIL"), null);
      assert.deepEqual(warnings, ['You are signed in as Teacher. Opening "Demo Class" replaces this sign-in.']);
      assert.deepEqual(calls, ["guest/invitation MAIL"]);
      answer = "Continue";
      me = { ...me, name: "Guest", isGuest: true };
      assert.equal((await add("MAIL"))?.authMode, "guest");
    } finally {
      network();
      dialogs();
      await signOut();
      await forgetServerUrl();
    }
  });

  it("connects with a code: signs in, opens the class, asks before another account is left and ends what it replaces", async () => {
    const course = { id: "c1", slug: "demo-class", title: "Demo Class", description: "", language: "en", modules: [] };
    const calls: string[] = [];
    const ended: string[] = [];
    const errors: string[] = [];
    const warnings: string[] = [];
    let me = { name: "Learner", roles: [], permissions: [], isGuest: false };
    let answer: string | undefined;
    let made = 0;
    const dialogs = replace(vscode.window, {
      showWarningMessage: async (message: string) => {
        warnings.push(message);
        return answer;
      },
      showErrorMessage: async (message: string) => void errors.push(message),
      showInformationMessage: async () => undefined,
    });
    const network = serve((route, body) => {
      calls.push(route);
      if (route === "/api/connect") {
        if (body.code === "G-AAAA-AAAA-AAAA") return respond(404);
        made++;
        return respond(200, { accessToken: `a${made}`, refreshToken: `r${made}`, expiresAt: "2099-01-01T00:00:00Z", courseId: "c1", courseTitle: "Demo Class" });
      }
      if (route === "/api/connect/end") {
        ended.push(body.refreshToken!);
        return new Response(null, { status: 204 });
      }
      if (route === "/api/auth/me") return respond(200, me);
      if (route === "/api/courses") return respond(200, []);
      if (route === "/api/courses/c1") return respond(200, course);
      return respond(404);
    });

    const connect = (code: string) => vscode.commands.executeCommand<{ authMode: string; userName: string } | null>("agenticTeacher.connectWithCode", code);
    try {
      await signOut();
      await forgetServerUrl();

      assert.equal(await connect("G-AAAA-AAAA-AAAA"), null);
      assert.deepEqual(errors, ["This code was already used or has expired."]);
      assert.equal(config().inspect("serverUrl")?.globalValue, undefined);

      const session = await connect("g 7kqm x4rd 9htw");
      assert.deepEqual([session?.authMode, session?.userName], ["connection", "Learner"]);
      assert.equal(config().inspect("serverUrl")?.globalValue, server);
      assert.equal(calls.filter((route) => route === "/api/courses/c1").length, 1, "the class page is loaded, once");
      assert.deepEqual([warnings, ended], [[], []]);

      // The same person again: no question, and the replaced connection is ended.
      assert.ok(await connect("G-7KQM-X4RD-9HTW"));
      assert.deepEqual([warnings, ended], [[], ["r1"]]);

      // Someone else, answered with no: the new connection is ended, the old sign-in stays.
      me = { ...me, name: "Other" };
      assert.equal(await connect("G-7KQM-X4RD-9HTW"), null);
      assert.deepEqual(warnings, ['You are signed in as Learner. Opening "Demo Class" replaces this sign-in.']);
      assert.deepEqual(ended, ["r1", "r3"]);
      assert.equal((await api.sessions.getSession())?.refreshToken, "r2");

      answer = "Continue";
      assert.equal((await connect("G-7KQM-X4RD-9HTW"))?.userName, "Other");
      assert.deepEqual(ended, ["r1", "r3", "r2"]);

      await signOut();
      assert.deepEqual(ended, ["r1", "r3", "r2", "r4"]);
      assert.equal(await api.sessions.getSession(), null);
    } finally {
      await signOut();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      network();
      dialogs();
      await forgetServerUrl();
    }
  });
});
