import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { parseConnectCode } from "../../src/connectCode";
import { ClassBuilderClient, HttpError, StoredSession } from "../../src/classClient";

const server = "https://class-builder-mcp.integrations.at";
const json = (status: number, body?: unknown) => new Response(body === undefined || status === 204 ? null : JSON.stringify(body), { status });
const connection = (expiresAt = "2000-01-01T00:00:00Z"): StoredSession => ({ serverUrl: server, authMode: "connection", accessToken: "old", refreshToken: "r1", expiresAt });

/** Renews to the token "new"; `renewal` answers instead when given. */
function fakeServer(renewal?: () => Response | Promise<Response>) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const route = String(input).slice(server.length);
    const token = new Headers(init?.headers).get("Authorization");
    calls.push(`${route} ${init?.body ?? token ?? ""}`.trim());
    if (route === "/api/connect/renew") return renewal ? renewal() : json(200, { accessToken: "new", expiresAt: "2099-01-01T00:00:00Z" });
    return token === "Bearer new" ? json(200, { name: "Learner", roles: [], permissions: [], isGuest: false }) : json(401);
  }) as typeof globalThis.fetch;
  return { calls, fetchImpl };
}

const renewCall = '/api/connect/renew {"refreshToken":"r1"}';

describe("parseConnectCode", () => {
  it("reads the server from the first letter, whatever the spacing and case", () => {
    assert.deepEqual(parseConnectCode("G-7KQM-X4RD-9HTW"), { serverUrl: server, code: "G-7KQM-X4RD-9HTW" });
    assert.deepEqual(parseConnectCode(" b7kqm x4rd9htw\n"), { serverUrl: "https://next.class-builder-mcp.integrations.at", code: "B-7KQM-X4RD-9HTW" });
    assert.equal(parseConnectCode("l-7kqm-x4rd-9htw").serverUrl, "http://localhost:5056");
  });

  it("throws for everything else", () => {
    for (const raw of ["", "X-7KQM-X4RD-9HTW", "G-7KQM-X4RD-9HT", "G-7KQM-X4RD-9HTWW", "G-7KQM-X4RD-9HT0", "G-7KQM-X4RD-9HTI", "https://class-builder.app/einladung#G"]) {
      assert.throws(() => parseConnectCode(raw), { message: "This is not a connection code." }, raw);
    }
  });
});

describe("a connection", () => {
  it("redeems a code", async () => {
    const answer = { accessToken: "a", refreshToken: "r", expiresAt: "2099-01-01T00:00:00Z", courseId: "c1", courseTitle: "Demo Class" };
    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      calls.push(`${init?.method} ${String(input)} ${init?.body}`);
      return calls.length === 1 ? json(200, answer) : json(404);
    }) as typeof globalThis.fetch;
    const client = new ClassBuilderClient({ session: { serverUrl: server, authMode: "none" }, fetchImpl });
    assert.deepEqual(await client.redeemConnectCode("G-7KQM-X4RD-9HTW"), answer);
    assert.deepEqual(calls, [`POST ${server}/api/connect {"code":"G-7KQM-X4RD-9HTW"}`]);
    await assert.rejects(client.redeemConnectCode("G-7KQM-X4RD-9HTW"), (err) => err instanceof HttpError && err.status === 404);
  });

  it("renews before the token ends and keeps the refresh token", async () => {
    const { calls, fetchImpl } = fakeServer();
    const saved: StoredSession[] = [];
    const client = new ClassBuilderClient({ session: connection(new Date(Date.now() + 30_000).toISOString()), fetchImpl, onSessionUpdated: (s) => void saved.push(s) });
    await client.me();
    assert.deepEqual(calls, [renewCall, "/api/auth/me Bearer new"]);
    assert.deepEqual(saved, [{ ...connection("2099-01-01T00:00:00Z"), accessToken: "new" }]);
  });

  it("renews once on a 401", async () => {
    const { calls, fetchImpl } = fakeServer();
    await new ClassBuilderClient({ session: connection("2099-01-01T00:00:00Z"), fetchImpl }).me();
    assert.deepEqual(calls, ["/api/auth/me Bearer old", renewCall, "/api/auth/me Bearer new"]);
  });

  it("is over when the renewal answers 401, not on another failure", async () => {
    const over = new ClassBuilderClient({ session: connection(), fetchImpl: fakeServer(() => json(401)).fetchImpl });
    await assert.rejects(over.me(), (err) => err instanceof HttpError && err.status === 401);
    const limited = new ClassBuilderClient({ session: connection(), fetchImpl: fakeServer(() => json(429)).fetchImpl });
    await assert.rejects(limited.me(), (err) => err instanceof HttpError && err.status === 429);
    const offline = new ClassBuilderClient({ session: connection(), fetchImpl: fakeServer(() => Promise.reject(new TypeError("fetch failed"))).fetchImpl });
    await assert.rejects(offline.me(), { message: "fetch failed" });
  });

  it("two clients renew at the same time, each once for its side by side requests", async () => {
    const { calls, fetchImpl } = fakeServer();
    const saved: StoredSession[] = [];
    const client = () => new ClassBuilderClient({ session: connection(), fetchImpl, onSessionUpdated: (s) => void saved.push(s) });
    const [a, b] = [client(), client()];
    await Promise.all([a.me(), a.me(), b.me(), b.me()]);
    assert.equal(calls.filter((c) => c === renewCall).length, 2);
    assert.deepEqual(saved.map((s) => [s.accessToken, s.refreshToken]), [["new", "r1"], ["new", "r1"]]);
  });

  it("ends on the server with its refresh token", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      calls.push(`${init?.method} ${String(input)} ${init?.body}`);
      return json(204);
    }) as typeof globalThis.fetch;
    await new ClassBuilderClient({ session: connection(), fetchImpl }).endConnection();
    assert.deepEqual(calls, [`POST ${server}/api/connect/end {"refreshToken":"r1"}`]);
  });
});
