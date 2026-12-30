import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import { extractZip, isZipBuffer } from "../../src/zipExtract";
import {
  ClassBuilderClient,
  HttpError,
  StoredSession,
  normalizeServerUrl,
  parseContentDispositionFilename,
  resolveMediaUrl,
} from "../../src/classClient";
import {
  downloadAsset,
  downloadClass,
  downloadClassAssets,
  downloadDemoOrLab,
  downloadModule,
} from "../../src/classDownloader";

interface ZipInput {
  name: string;
  data: Buffer | string;
  deflate?: boolean;
  flags?: number;
  externalAttributes?: number;
}

/** Minimal pure-Node ZIP builder for deterministic unit tests (Stored and Deflate). */
function buildZip(entries: ZipInput[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8");
    const method = entry.deflate ? 8 : 0;
    const comp = entry.deflate ? zlib.deflateRawSync(raw) : raw;
    const flags = (entry.flags ?? 0) | 0x0800; // UTF-8
    const crc = zlib.crc32(raw) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(3 << 8 | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE((entry.externalAttributes ?? 0) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += local.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeTempDir(prefix = "agentic-teacher-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("zipExtract", () => {
  it("extracts stored and deflated entries, nested folders and UTF-8 names, skipping OS noise", () => {
    const zip = buildZip([
      { name: "starter/src/index.ts", data: "export const n = 1;\n", deflate: true },
      { name: "starter/Übung.md", data: "# Übung\n", deflate: false },
      { name: "__MACOSX/._index.ts", data: "noise" },
      { name: "starter/.DS_Store", data: "noise" },
    ]);
    assert.equal(isZipBuffer(zip), true);
    const dir = makeTempDir();
    try {
      const files = extractZip(zip, dir);
      assert.deepEqual(files, ["starter/src/index.ts", "starter/Übung.md"]);
      assert.equal(fs.readFileSync(path.join(dir, "starter", "src", "index.ts"), "utf8"), "export const n = 1;\n");
      assert.equal(fs.readFileSync(path.join(dir, "starter", "Übung.md"), "utf8"), "# Übung\n");
      assert.equal(fs.existsSync(path.join(dir, "__MACOSX")), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects path traversal, drive letters, symlinks and encrypted entries", () => {
    const dir = makeTempDir();
    try {
      assert.throws(() => extractZip(buildZip([{ name: "../escape.txt", data: "x" }]), dir), /traversal/i);
      assert.throws(() => extractZip(buildZip([{ name: "C:/evil.txt", data: "x" }]), dir), /absolute/i);
      assert.throws(
        () => extractZip(buildZip([{ name: "link", data: "/etc/passwd", externalAttributes: 0o120777 << 16 }]), dir),
        /symbolic links/i,
      );
      assert.throws(() => extractZip(buildZip([{ name: "secret.txt", data: "x", flags: 0x01 }]), dir), /encrypted/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("classClient helpers and auth", () => {
  it("normalizes server URLs, resolves media URLs and parses content-disposition filenames", () => {
    assert.equal(normalizeServerUrl("https://example.com///"), "https://example.com");
    assert.throws(() => normalizeServerUrl("ftp://example.com"));
    assert.equal(
      resolveMediaUrl("https://example.com/", "k/abc/classes/demo/file.zip"),
      "https://example.com/media/k/abc/classes/demo/file.zip",
    );
    assert.equal(resolveMediaUrl("https://example.com", "/media/k/abc/x.zip"), "https://example.com/media/k/abc/x.zip");
    assert.equal(resolveMediaUrl("https://example.com", "https://cdn.example.com/a.zip"), "https://cdn.example.com/a.zip");
    assert.equal(parseContentDispositionFilename('attachment; filename="my-class.zip"'), "my-class.zip");
    assert.equal(parseContentDispositionFilename("attachment; filename*=UTF-8''%C3%9Cbung.zip"), "Übung.zip");
  });

  it("refreshes an expired OAuth token on 401 and persists the updated session", async () => {
    let tokenCalls = 0;
    const updated: StoredSession[] = [];
    const server = http.createServer((req, res) => {
      if (req.url === "/.well-known/oauth-authorization-server") {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: base,
            authorization_endpoint: `${base}/oauth/authorize`,
            token_endpoint: `${base}/oauth/token`,
            registration_endpoint: `${base}/oauth/register`,
          }),
        );
        return;
      }
      if (req.url === "/oauth/token" && req.method === "POST") {
        tokenCalls++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ access_token: "fresh-token", refresh_token: "fresh-refresh", expires_in: 3600 }));
        return;
      }
      if (req.url === "/api/courses") {
        if (req.headers.authorization !== "Bearer fresh-token") {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify([{ id: "c1", slug: "demo", title: "Demo", description: "", language: "en", moduleCount: 1, slideCount: 1, labCount: 1, demoCount: 1 }]));
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const client = new ClassBuilderClient({
        session: {
          serverUrl: base,
          authMode: "oauth",
          accessToken: "stale-token",
          refreshToken: "old-refresh",
          clientId: "mcp1.client",
        },
        onSessionUpdated: (s) => {
          updated.push(s);
        },
      });
      const courses = await client.listCourses();
      assert.equal(courses.length, 1);
      assert.equal(courses[0].slug, "demo");
      assert.equal(tokenCalls, 1);
      assert.equal(updated.length, 1);
      assert.equal(updated[0].accessToken, "fresh-token");
      assert.equal(updated[0].refreshToken, "fresh-refresh");
    } finally {
      server.close();
    }
  });

  it("supports guest email-code and local MFA sign-in endpoints", async () => {
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};

      if (req.url === "/api/guest/start") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ challengeId: "g-ch-1", channel: "email", target: body.target }));
        return;
      }
      if (req.url === "/api/guest/verify") {
        assert.equal(body.challengeId, "g-ch-1");
        assert.equal(body.code, "123456");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ session: { token: "guest-jwt", expiresAt: "2030-01-01T00:00:00Z" } }));
        return;
      }
      if (req.url === "/api/auth/login") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ mfaRequired: true, challengeId: "l-ch-1", maskedEmail: "a***@example.com" }));
        return;
      }
      if (req.url === "/api/auth/login/verify") {
        assert.equal(body.challengeId, "l-ch-1");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: "local-jwt", expiresAt: "2030-01-01T00:00:00Z" }));
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const client = new ClassBuilderClient({ session: { serverUrl: base, authMode: "none" } });
      const gc = await client.startGuestSignIn("learner@example.com");
      assert.equal(gc.challengeId, "g-ch-1");
      const gv = await client.verifyGuestSignIn(gc.challengeId, "123456");
      assert.equal(gv.token, "guest-jwt");

      const lc = await client.loginLocal("alice", "pw");
      assert.equal(lc.maskedEmail, "a***@example.com");
      const lv = await client.verifyLocalLogin(lc.challengeId, "654321");
      assert.equal(lv.token, "local-jwt");
    } finally {
      server.close();
    }
  });
});

describe("classDownloader", () => {
  it("downloads full class export and unpacks nested class-builder/assets zip into repo paths", async () => {
    const assetsZip = buildZip([
      { name: "01-intro/labs/hello/starter/app.ts", data: "console.log('starter');\n", deflate: true },
      { name: "01-intro/demos/live/demo-code/run.ts", data: "console.log('demo');\n", deflate: true },
    ]);
    const exportZip = buildZip([
      { name: "class-builder-course.json", data: JSON.stringify({ slug: "ts-class", title: "TS Class" }), deflate: true },
      { name: "01-intro/labs/hello/README.md", data: "# Hello Lab\n", deflate: true },
      { name: "class-builder/assets/ts-class-assets.zip", data: assetsZip },
    ]);

    const server = http.createServer((req, res) => {
      if (req.url === "/api/courses/c1/export") {
        res.writeHead(200, { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="ts-class.zip"' });
        res.end(exportZip);
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const dir = makeTempDir();
    try {
      const client = new ClassBuilderClient({ session: { serverUrl: base, authMode: "local", accessToken: "t" } });
      const result = await downloadClass(client, "c1", "ts-class", dir);
      assert.equal(result.mode, "export");
      assert.equal(fs.readFileSync(path.join(dir, "ts-class", "01-intro", "labs", "hello", "README.md"), "utf8"), "# Hello Lab\n");
      assert.equal(
        fs.readFileSync(path.join(dir, "ts-class", "01-intro", "labs", "hello", "starter", "app.ts"), "utf8"),
        "console.log('starter');\n",
      );
      assert.equal(
        fs.readFileSync(path.join(dir, "ts-class", "01-intro", "demos", "live", "demo-code", "run.ts"), "utf8"),
        "console.log('demo');\n",
      );
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("unpacks class-builder/downloads entries from export when no combined assets zip exists", async () => {
    const starterZip = buildZip([{ name: "starter/app.cs", data: "class App {}\n", deflate: true }]);
    const exportZip = buildZip([
      { name: "class-builder-course.json", data: JSON.stringify({ slug: "net-class", title: ".NET Class" }) },
      { name: "01-intro/labs/README.md", data: "# Lab\n" },
      { name: "class-builder/downloads/01-intro/labs/starter.zip", data: starterZip },
      { name: "class-builder/downloads/01-intro/demos/data.csv", data: "a,b\n1,2\n" },
    ]);

    const server = http.createServer((req, res) => {
      if (req.url === "/api/courses/c2/export") {
        res.writeHead(200, { "Content-Type": "application/zip" }).end(exportZip);
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const dir = makeTempDir();
    try {
      const client = new ClassBuilderClient({ session: { serverUrl: base, authMode: "none" } });
      const result = await downloadClass(client, "c2", "net-class", dir);
      assert.equal(result.mode, "export");
      assert.equal(fs.readFileSync(path.join(dir, "net-class", "01-intro", "labs", "starter", "app.cs"), "utf8"), "class App {}\n");
      assert.equal(fs.readFileSync(path.join(dir, "net-class", "01-intro", "demos", "data.csv"), "utf8"), "a,b\n1,2\n");
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to learner endpoints on 403 export and downloads guides, setup, labs, demos and assets", async () => {
    const starterZip = buildZip([{ name: "starter/main.ts", data: "export const ok = true;\n", deflate: true }]);
    const solutionZip = buildZip([{ name: "solution/main.ts", data: "export const ok = 42;\n", deflate: true }]);
    const assetsZip = buildZip([
      { name: "01-basics/labs/lab-01/starter/main.ts", data: "export const ok = true;\n", deflate: true },
      { name: "01-basics/demos/demo-01/sample.sql", data: "SELECT 1;\n", deflate: true },
    ]);

    const server = http.createServer((req, res) => {
      if (req.url === "/api/courses/c1/export") {
        res.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "Forbidden" }));
        return;
      }
      if (req.url === "/api/courses/c1") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            id: "c1",
            slug: "cloud-101",
            title: "Cloud 101",
            description: "",
            language: "en",
            deployment: { title: "Deploy", guide: "# Deployment Guide\n" },
            setupRequirements: [{ number: 1, title: "SDK", guidePath: "setup/sdk.md" }],
            modules: [
              {
                id: "m1",
                sequence: 1,
                slug: "01-basics",
                title: "Basics",
                slideCount: 2,
                labCount: 1,
                demoCount: 1,
                labs: [{ id: "l1", sequence: 1, slug: "lab-01", title: "Lab 1" }],
                demos: [{ id: "d1", sequence: 1, slug: "demo-01", title: "Demo 1" }],
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/api/courses/c1/setup/1") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({ number: 1, title: "SDK", guidePath: "setup/sdk.md", markdownContent: "# Install SDK\n", downloads: [] }),
        );
        return;
      }
      if (req.url === "/api/modules/m1") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            id: "m1",
            sequence: 1,
            slug: "01-basics",
            title: "Basics",
            knowledgeMarkdown: "# Basics Knowledge\n",
            courseId: "c1",
            courseSlug: "cloud-101",
            assetsUrl: "k/sig/classes/cloud-101/class-builder/assets/cloud-101-assets.zip",
            labs: [
              {
                id: "l1",
                sequence: 1,
                slug: "lab-01",
                title: "Lab 1",
                downloads: [
                  { kind: "starter", name: "starter", url: "k/sig/classes/cloud-101/class-builder/downloads/01-basics/starter.zip" },
                  { kind: "solution", name: "solution", url: "k/sig/classes/cloud-101/class-builder/downloads/01-basics/solution.zip" },
                ],
              },
            ],
            demos: [
              {
                id: "d1",
                sequence: 1,
                slug: "demo-01",
                title: "Demo 1",
                downloads: [{ kind: "file", name: "sample.sql", url: "k/sig/classes/cloud-101/class-builder/downloads/01-basics/sample.sql" }],
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/api/labs/l1") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({ id: "l1", moduleId: "m1", sequence: 1, slug: "lab-01", title: "Lab 1", markdownContent: "# Lab 1 Guide\n" }),
        );
        return;
      }
      if (req.url === "/api/demos/d1") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({ id: "d1", moduleId: "m1", sequence: 1, slug: "demo-01", title: "Demo 1", markdownContent: "# Demo 1 Guide\n" }),
        );
        return;
      }
      if (req.url === "/media/k/sig/classes/cloud-101/class-builder/assets/cloud-101-assets.zip") {
        res.writeHead(200, { "Content-Type": "application/zip" }).end(assetsZip);
        return;
      }
      if (req.url === "/media/k/sig/classes/cloud-101/class-builder/downloads/01-basics/starter.zip") {
        res.writeHead(200, { "Content-Type": "application/zip" }).end(starterZip);
        return;
      }
      if (req.url === "/media/k/sig/classes/cloud-101/class-builder/downloads/01-basics/solution.zip") {
        res.writeHead(200, { "Content-Type": "application/zip" }).end(solutionZip);
        return;
      }
      if (req.url === "/media/k/sig/classes/cloud-101/class-builder/downloads/01-basics/sample.sql") {
        res.writeHead(200, { "Content-Type": "text/plain" }).end("SELECT 1;\n");
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const dir = makeTempDir();
    try {
      const client = new ClassBuilderClient({ session: { serverUrl: base, authMode: "guest", accessToken: "guest-jwt" } });

      // 1. Full class learner fallback
      const classRes = await downloadClass(client, "c1", "cloud-101", path.join(dir, "whole"));
      assert.equal(classRes.mode, "learner");
      assert.equal(fs.readFileSync(path.join(dir, "whole", "cloud-101", "deployment.md"), "utf8"), "# Deployment Guide\n");
      assert.equal(fs.readFileSync(path.join(dir, "whole", "cloud-101", "setup", "01-SDK", "README.md"), "utf8"), "# Install SDK\n");
      assert.equal(fs.readFileSync(path.join(dir, "whole", "cloud-101", "01-basics", "knowledge.md"), "utf8"), "# Basics Knowledge\n");
      assert.equal(fs.readFileSync(path.join(dir, "whole", "cloud-101", "01-basics", "labs", "lab-01", "README.md"), "utf8"), "# Lab 1 Guide\n");
      assert.equal(fs.readFileSync(path.join(dir, "whole", "cloud-101", "01-basics", "demos", "demo-01", "README.md"), "utf8"), "# Demo 1 Guide\n");
      assert.equal(
        fs.readFileSync(path.join(dir, "whole", "cloud-101", "01-basics", "labs", "lab-01", "starter", "main.ts"), "utf8"),
        "export const ok = true;\n",
      );

      // 2. Single lab with starter + solution assets extracted
      const mod = await client.getModule("m1");
      const labRes = await downloadDemoOrLab(client, "lab", "cloud-101", "01-basics", mod.labs[0], path.join(dir, "single-lab"));
      assert.equal(fs.readFileSync(labRes.guideFile!, "utf8"), "# Lab 1 Guide\n");
      assert.equal(fs.readFileSync(path.join(labRes.rootDir, "starter", "main.ts"), "utf8"), "export const ok = true;\n");
      assert.equal(fs.readFileSync(path.join(labRes.rootDir, "solution", "main.ts"), "utf8"), "export const ok = 42;\n");

      // 3. Single demo with single-file asset
      const demoRes = await downloadDemoOrLab(client, "demo", "cloud-101", "01-basics", mod.demos[0], path.join(dir, "single-demo"));
      assert.equal(fs.readFileSync(demoRes.guideFile!, "utf8"), "# Demo 1 Guide\n");
      assert.equal(fs.readFileSync(path.join(demoRes.rootDir, "sample.sql"), "utf8"), "SELECT 1;\n");

      // 4. Single module download
      const modRes = await downloadModule(client, "cloud-101", "m1", path.join(dir, "single-mod"));
      assert.equal(fs.readFileSync(path.join(modRes.rootDir, "knowledge.md"), "utf8"), "# Basics Knowledge\n");
      assert.equal(fs.readFileSync(path.join(modRes.rootDir, "labs", "lab-01", "starter", "main.ts"), "utf8"), "export const ok = true;\n");

      // 5. All demo & lab assets for a class
      const assetsRes = await downloadClassAssets(client, "c1", "cloud-101", path.join(dir, "assets-only"));
      assert.equal(
        fs.readFileSync(path.join(assetsRes.rootDir, "01-basics", "demos", "demo-01", "sample.sql"), "utf8"),
        "SELECT 1;\n",
      );

      // 6. Single asset download (file)
      const oneAsset = await downloadAsset(client, mod.demos[0].downloads![0], path.join(dir, "one-asset"));
      assert.deepEqual(oneAsset.files, ["sample.sql"]);
      assert.equal(fs.readFileSync(path.join(dir, "one-asset", "sample.sql"), "utf8"), "SELECT 1;\n");

      // Ensure 404 propagates as HttpError
      await assert.rejects(() => client.getLab("missing"), (err: unknown) => err instanceof HttpError && err.status === 404);
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
