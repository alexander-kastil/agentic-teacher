import { after, before, describe, it } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import { ClassBuilderClient, DownloadLink, LabSummary } from "../../src/classClient";
import { downloadClass, downloadClassAssets, downloadDemoOrLab, downloadItemAssets, downloadModule } from "../../src/classDownloader";

/** An archive of stored entries, which is all the extractor needs. */
function zip(names: string[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const file = Buffer.from(name);
    const data = Buffer.from(`${name}\n`);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt32LE(zlib.crc32(data) >>> 0, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(file.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(file.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(head, file, data);
    central.push(entry, file);
    offset += head.length + file.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const LAB = "lab-01-process-doc-skill";
// As the server packs them: every archive has the folder of the repository at its top.
const archives: Record<string, Buffer> = {
  [`${LAB}.zip`]: zip([`${LAB}/memo.pdf`, `${LAB}/handbook-library/register.xlsx`]),
  [`${LAB}-solution.zip`]: zip([`${LAB}-solution/plan.md`]),
  "mcp-auth-cs.zip": zip(["mcp-auth-cs/Program.cs"]),
  "flat-starter.zip": zip(["app.ts"]),
  "flat-solution.zip": zip(["app.ts"]),
  "readme.zip": zip([`${LAB}/README.md`, `${LAB}/app.ts`]),
  "begin.zip": zip(["app/one.ts"]),
  "end.zip": zip(["app/two.ts"]),
};
const link = (kind: string, name: string): DownloadLink => ({ kind, name, url: `k/s/${name}.zip` });
const lab: LabSummary = { id: "l1", sequence: 1, slug: LAB, title: "Process doc", downloads: [link("starter", LAB), link("solution", `${LAB}-solution`)] };
const mod = { id: "m1", sequence: 3, slug: "03-skills", title: "Skills", courseId: "c1", courseSlug: "cowork", labs: [lab], demos: [], assetsUrl: "k/s/all.zip" };

const filesIn = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replace(/\\/g, "/"))
    .sort();

describe("where a download lands", () => {
  let server: http.Server;
  let client: ClassBuilderClient;
  let dir: string;
  const at = (name: string) => path.join(dir, name);

  before(async () => {
    server = http.createServer((req, res) => {
      const json = (body: unknown) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      if (req.url === "/api/courses/c1/export") return res.writeHead(403).end();
      if (req.url === "/api/courses/c1") return json({ id: "c1", slug: "cowork", title: "Cowork", modules: [mod] });
      if (req.url === "/api/modules/m1") return json(mod);
      if (req.url === "/api/labs/l1") return json({ ...lab, moduleId: "m1", markdownContent: "# Guide\n" });
      const archive = archives[req.url!.split("/").pop()!];
      if (archive) return res.writeHead(200, { "Content-Type": "application/zip" }).end(archive);
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    client = new ClassBuilderClient({ session: { serverUrl, authMode: "none" } });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "class-teacher-test-places-"));
  });

  after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("does not make the lab's folder a second time, and keeps another top folder", async () => {
    const result = await downloadDemoOrLab(client, "lab", "cowork", "03-skills", lab, at("alone"));
    const expected = ["README.md", "handbook-library/register.xlsx", `${LAB}-solution/plan.md`, "memo.pdf"];
    assert.deepEqual(filesIn(result.rootDir), expected);
    assert.deepEqual([...result.files].sort(), expected);

    await downloadItemAssets(client, [link("file", "mcp-auth-cs")], at("other/lab-02"));
    assert.deepEqual(filesIn(at("other/lab-02")), ["mcp-auth-cs/Program.cs"]);
  });

  it("puts a lab in the same folder with the same files alone, with its module, with the class and with its assets", async () => {
    const alone = await downloadDemoOrLab(client, "lab", "cowork", "03-skills", lab, at("one"));
    await downloadModule(client, "cowork", "m1", at("module"));
    await downloadClass(client, "c1", "cowork", at("class"));
    await downloadClassAssets(client, "c1", "cowork", at("assets"));
    const folder = path.relative(at("one"), alone.rootDir);
    for (const way of ["module", "class"]) assert.deepEqual(filesIn(path.join(at(way), folder)), filesIn(alone.rootDir), way);
    assert.deepEqual(
      filesIn(path.join(at("assets"), folder)),
      filesIn(alone.rootDir).filter((f) => f !== "README.md"),
    );
  });

  it("gives starter and solution a folder each only when their files would land on each other", async () => {
    const files = await downloadItemAssets(client, [link("starter", "flat-starter"), link("solution", "flat-solution")], at("flat"));
    assert.deepEqual(filesIn(at("flat")), ["solution/app.ts", "starter/app.ts"]);
    assert.deepEqual(files.sort(), ["solution/app.ts", "starter/app.ts"]);
  });

  it("puts a starter and a solution whose folders have the same name into starter and solution", async () => {
    await downloadItemAssets(client, [link("starter", "begin"), link("solution", "end")], at("same"));
    assert.deepEqual(filesIn(at("same")), ["solution/app/two.ts", "starter/app/one.ts"]);
  });

  it("keeps the folder of an archive with a readme of its own, which would take the guide's place", async () => {
    await downloadItemAssets(client, [link("starter", "readme")], at(`readme/${LAB}`));
    assert.deepEqual(filesIn(at(`readme/${LAB}`)), [`${LAB}/README.md`, `${LAB}/app.ts`]);
  });
});
