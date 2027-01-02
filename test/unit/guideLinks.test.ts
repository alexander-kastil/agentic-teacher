import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { ClassBuilderClient } from "../../src/classClient";
import { downloadClass, downloadDemoOrLab, downloadModule } from "../../src/classDownloader";
import { isEarlierForm } from "../../src/guideLinks";
import { rewriteLinks } from "../../src/markdownLinks";
import { findChanged } from "../../src/placeFiles";

/** An archive of one stored entry. */
function zip(name: string): Buffer {
  const file = Buffer.from(name);
  const data = Buffer.from("content\n");
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt32LE(data.length, 18);
  head.writeUInt32LE(data.length, 22);
  head.writeUInt16LE(file.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt32LE(data.length, 20);
  entry.writeUInt32LE(data.length, 24);
  entry.writeUInt16LE(file.length, 28);
  const local = Buffer.concat([head, file, data]);
  const directory = Buffer.concat([entry, file]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, directory, end]);
}

const download = (kind: string, name: string, repo: string) => ({ kind, name, url: `/media/k/x/class-builder/downloads/${repo}` });

const LAB = [
  "# Lab",
  "[demo](../../demos/01-setup/01-intro/readme.md#step-2)",
  "[other module](../02-skills/lab-01-skill.md)",
  "[app.py](starter/app.py) [solution](starter-solution/) [shared](lab-01-tool/tool.py)",
  "![diagram](images/flow.svg) ![gone](images/gone.png)",
  "[notes](01-presenter.md), [rules](../../.claude/rules/git.md), [web](https://example.com/a), [here](#here)",
  '<a href="../../demos/01-setup/01-intro/readme.md">html</a> <img src="images/flow.svg" alt="html image">',
  "[by reference][ref] and [dead][gone]",
  "",
  "`[code](in/span.md)`",
  "",
  "```md",
  "[code](in/fence.md)",
  "```",
  "",
  "[ref]: ../../demos/01-setup/01-intro/readme.md",
  "[gone]: ../../src/nothing.md",
  "",
].join("\n");

const lab = {
  id: "l1",
  sequence: 1,
  slug: "lab-01-setup",
  title: "Lab",
  downloads: [
    download("starter", "starter", "labs/01-setup/starter.zip"),
    download("solution", "starter-solution", "labs/01-setup/starter-solution.zip"),
    download("file", "lab-01-tool", "labs/01-setup/lab-01-tool.zip"),
  ],
};
const demo = { id: "d1", sequence: 1, slug: "01-intro", title: "Intro", downloads: [] };
const other = { id: "l2", sequence: 1, slug: "lab-01-skill", title: "Skill", downloads: [download("starter", "kit", "labs/02-skills/kit.zip")] };
const m1 = {
  id: "m1",
  sequence: 1,
  slug: "01-setup",
  title: "Setup",
  courseId: "c1",
  courseSlug: "cc",
  knowledgeMarkdown: "[lab](../../labs/01-setup/lab-01-setup.md) [intro](01-intro/) [skills](../02-skills/readme.md)\n",
  mediaRoot: "k/x/classes/cc/",
  labs: [lab],
  demos: [demo],
};
const m2 = { ...m1, id: "m2", sequence: 2, slug: "02-skills", title: "Skills", knowledgeMarkdown: "# Skills\n", labs: [other], demos: [] };

const metadata = {
  modules: [
    {
      number: 1,
      knowledge: "demos/01-setup/readme.md",
      demos: [{ guide: "demos/01-setup/01-intro/readme.md" }],
      labs: [{ guide: "labs/01-setup/lab-01-setup.md" }],
    },
    { number: 2, knowledge: "demos/02-skills/readme.md", demos: [], labs: [{ guide: "labs/02-skills/lab-01-skill.md" }] },
  ],
};

const guides: Record<string, string> = {
  l1: LAB,
  d1: "[lab](../../../labs/01-setup/lab-01-setup.md) [setup](../../../setup/tools.md) [kit](../../../labs/02-skills/kit/tool.py)\n",
  l2: "[back](../01-setup/lab-01-setup.md)\n",
};

describe("links of downloaded guides", () => {
  let server: http.Server;
  let client: ClassBuilderClient;
  let serverUrl: string;
  let dir: string;
  let withMetadata = true;
  const at = (...parts: string[]) => path.join(dir, ...parts);
  const read = (...parts: string[]) => fs.readFileSync(at(...parts), "utf8");

  before(async () => {
    server = http.createServer((req, res) => {
      const url = req.url!;
      const json = (body: unknown) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      if (url === "/api/courses/c1/export") return res.writeHead(403).end();
      if (url === "/api/courses/c1")
        return json({ id: "c1", slug: "cc", modules: [m1, m2], mediaRoot: "k/x/classes/cc/", setupRequirements: [{ number: 1, title: "Tools", guidePath: "setup/tools.md" }] });
      if (url === "/api/courses/c1/metadata") return withMetadata ? json(metadata) : json({ teach: ".teach" });
      if (url === "/api/courses/c1/setup/1")
        return json({ number: 1, title: "Tools", guidePath: "setup/tools.md", markdownContent: "[lab](../labs/01-setup/lab-01-setup.md)\n", downloads: [] });
      if (url === "/api/modules/m1") return json(m1);
      if (url === "/api/modules/m2") return json(m2);
      const guide = /^\/api\/(?:labs|demos)\/(\w+)$/.exec(url)?.[1];
      if (guide) return json({ id: guide, moduleId: guide === "l2" ? "m2" : "m1", title: "T", markdownContent: guides[guide] });
      if (url === "/media/k/x/classes/cc/labs/01-setup/images/flow.svg") return res.writeHead(200).end("<svg/>");
      const archive = /\/downloads\/.*\/([^/]+)\.zip$/.exec(url)?.[1];
      if (archive) return res.writeHead(200).end(zip(`${archive}/${archive.startsWith("starter") ? "app.py" : "tool.py"}`));
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    serverUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
    client = new ClassBuilderClient({ session: { serverUrl, authMode: "none" } });
  });

  beforeEach(() => {
    withMetadata = true;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "class-teacher-test-links-"));
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  after(() => server.close());

  const LAB_FILE = ["cc", "01-setup", "labs", "lab-01-setup", "README.md"];

  it("links guides, downloads and images of a whole class to where they lie", async () => {
    const result = await downloadClass(client, "c1", "cc", dir);
    const text = read(...LAB_FILE);
    assert.match(text, /\[demo\]\(\.\.\/\.\.\/demos\/01-intro\/README\.md#step-2\)/);
    assert.match(text, /\[other module\]\(\.\.\/\.\.\/\.\.\/02-skills\/labs\/lab-01-skill\/README\.md\)/);
    assert.match(text, /\[app\.py\]\(starter\/app\.py\) \[solution\]\(starter-solution\/\) \[shared\]\(lab-01-tool\/tool\.py\)/);
    assert.match(text, /!\[diagram\]\(images\/flow\.svg\) gone$/m);
    assert.match(text, /^notes, rules, \[web\]\(https:\/\/example\.com\/a\), \[here\]\(#here\)$/m);
    assert.match(text, /<a href="\.\.\/\.\.\/demos\/01-intro\/README\.md">html<\/a> <img src="images\/flow\.svg" alt="html image">/);
    assert.match(text, /\[by reference\]\[ref\] and dead$/m);
    assert.match(text, /^\[ref\]: \.\.\/\.\.\/demos\/01-intro\/README\.md$/m);
    assert.doesNotMatch(text, /\[gone\]:/);
    assert.match(text, /`\[code\]\(in\/span\.md\)`/);
    assert.match(text, /^\[code\]\(in\/fence\.md\)$/m);
    assert.equal(read("cc", "01-setup", "labs", "lab-01-setup", "images", "flow.svg"), "<svg/>");
    assert.ok(result.files.includes("01-setup/labs/lab-01-setup/images/flow.svg"));

    assert.equal(
      read("cc", "01-setup", "knowledge.md"),
      "[lab](labs/lab-01-setup/README.md) [intro](demos/01-intro/README.md) [skills](../02-skills/knowledge.md)\n",
    );
    assert.equal(
      read("cc", "01-setup", "demos", "01-intro", "README.md"),
      "[lab](../../labs/lab-01-setup/README.md) [setup](../../../setup/01-Tools/README.md) [kit](../../../02-skills/labs/lab-01-skill/kit/tool.py)\n",
    );
    assert.equal(read("cc", "setup", "01-Tools", "README.md"), "[lab](../../01-setup/labs/lab-01-setup/README.md)\n");
  });

  it("links a guide that is not there to its page in the app, and to the file once it is", async () => {
    await downloadDemoOrLab(client, "lab", "cc", "01-setup", lab, dir);
    const alone = read(...LAB_FILE);
    // A server without an app of its own has no page to link to, so the words stay.
    assert.match(alone, /^demo$/m);
    assert.match(alone, /^other module$/m);
    assert.match(alone, /\[app\.py\]\(starter\/app\.py\)/);

    // Module 2 already lies in the folder the next download goes to.
    await downloadModule(client, "cc", "m2", at("dest"));
    await downloadModule(client, "cc", "m1", at("stage"), undefined, at("dest"));
    assert.match(read("stage", ...LAB_FILE), /\[other module\]\(\.\.\/\.\.\/\.\.\/02-skills\/labs\/lab-01-skill\/README\.md\)/);
  });

  it("uses the app page of a server that has one", async () => {
    const app = new ClassBuilderClient({
      session: { serverUrl: "https://class-builder-mcp.integrations.at", authMode: "none" },
      fetchImpl: (input, init) => fetch(String(input).replace("https://class-builder-mcp.integrations.at", serverUrl), init),
    });
    await downloadDemoOrLab(app, "lab", "cc", "01-setup", lab, dir);
    const text = read(...LAB_FILE);
    assert.match(text, /\[demo\]\(https:\/\/class-builder\.app\/demos\/d1\)/);
    assert.match(text, /\[other module\]\(https:\/\/class-builder\.app\/labs\/l2\)/);
  });

  it("without metadata still links the downloads and images and drops the rest", async () => {
    withMetadata = false;
    await downloadDemoOrLab(client, "lab", "cc", "01-setup", lab, dir);
    const text = read(...LAB_FILE);
    assert.match(text, /^demo$/m);
    assert.match(text, /\[app\.py\]\(starter\/app\.py\) \[solution\]\(starter-solution\/\)/);
    assert.match(text, /!\[diagram\]\(images\/flow\.svg\)/);
  });

  it("keeps only the words of a link in a guide whose place in the class is unknown", async () => {
    withMetadata = false;
    await downloadClass(client, "c1", "cc", dir);
    assert.equal(read("cc", "01-setup", "knowledge.md"), "lab intro skills\n");
    assert.equal(read("cc", "02-skills", "knowledge.md"), "# Skills\n");
    assert.equal(read("cc", "setup", "01-Tools", "README.md"), "lab\n");
  });

  it("asks nothing when the same thing is downloaded again", async () => {
    await downloadModule(client, "cc", "m1", at("dest"));
    await downloadModule(client, "cc", "m1", at("stage"), undefined, at("dest"));
    assert.deepEqual(findChanged(at("stage"), at("dest")), []);
  });

  it("takes a guide with fewer links resolved as its own, and a guide the learner wrote in as theirs", () => {
    const server = "https://class-builder-mcp.integrations.at";
    const now = "see [a](../a/README.md) and [b](b.md) ![i](i.png)\n";
    assert.ok(isEarlierForm("see [a](https://class-builder.app/labs/1) and b ![i](i.png)\n", now, server));
    assert.ok(!isEarlierForm("see [a](../a/README.md) and [b](b.md) ![i](i.png)\nmy note\n", now, server));
    assert.ok(!isEarlierForm("see [a](mine.md) and [b](b.md) ![i](i.png)\n", now, server));
  });
});

describe("labs and demos that share a slug, and text files beside a guide", () => {
  let server: http.Server;
  let client: ClassBuilderClient;
  let dir: string;
  const at = (...parts: string[]) => path.join(dir, ...parts);
  const read = (...parts: string[]) => fs.readFileSync(at(...parts), "utf8");

  const text = (name: string) => download("file", name, `labs/01-agents/a/${name}`);
  const first = { id: "l1", sequence: 1, slug: "instructions", title: "One", downloads: [text("demo-one.md"), text("readme.md")] };
  const second = { id: "l2", sequence: 2, slug: "instructions", title: "Two", downloads: [] };
  const mod = {
    id: "m1",
    sequence: 1,
    slug: "01-agents",
    title: "Agents",
    courseId: "c1",
    courseSlug: "maf",
    knowledgeMarkdown: "[one](../../labs/01-agents/a/instructions.md) [two](../../labs/01-agents/b/instructions.md) [steps](../../labs/01-agents/a/demo-one.md)\n",
    mediaRoot: "k/x/classes/maf/",
    labs: [first, second],
    demos: [],
  };
  const files: Record<string, string> = {
    "demo-one.md": "[guide](instructions.md) [overview](readme.md) ![shot](images/a.png) [notes](secret.md)\n",
    "readme.md": "# Overview\n",
  };

  before(async () => {
    server = http.createServer((req, res) => {
      const url = req.url!;
      const json = (body: unknown) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      if (url === "/api/courses/c1/export") return res.writeHead(403).end();
      if (url === "/api/courses/c1") return json({ id: "c1", slug: "maf", modules: [mod], mediaRoot: "k/x/classes/maf/" });
      if (url === "/api/courses/c1/metadata")
        return json({
          modules: [{ number: 1, knowledge: "demos/01-agents/readme.md", labs: [{ guide: "labs/01-agents/a/instructions.md" }, { guide: "labs/01-agents/b/instructions.md" }] }],
        });
      if (url === "/api/modules/m1") return json(mod);
      const lab = /^\/api\/labs\/(\w+)$/.exec(url)?.[1];
      if (lab) return json({ id: lab, moduleId: "m1", title: lab, markdownContent: lab === "l1" ? "# One\n[steps](demo-one.md)\n" : "# Two\n" });
      if (url === "/media/k/x/classes/maf/labs/01-agents/a/images/a.png") return res.writeHead(200).end("png");
      const file = /\/downloads\/.*\/([^/]+\.md)$/.exec(url)?.[1];
      if (file) return res.writeHead(200).end(files[file]);
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    client = new ClassBuilderClient({ session: { serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, authMode: "none" } });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "class-teacher-test-links-"));
    await downloadClass(client, "c1", "maf", dir);
  });

  after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const MODULE = ["maf", "01-agents"];

  it("gives each lab of a repeated slug a folder of its own, with its number in front", async () => {
    assert.deepEqual(fs.readdirSync(at(...MODULE, "labs")).sort(), ["01-instructions", "02-instructions"]);
    assert.match(read(...MODULE, "labs", "02-instructions", "README.md"), /^# Two/);
    assert.match(read(...MODULE, "knowledge.md"), /^\[one\]\(labs\/01-instructions\/README\.md\) \[two\]\(labs\/02-instructions\/README\.md\)/);
    const alone = await downloadDemoOrLab(client, "lab", "maf", "01-agents", second, at("alone"));
    assert.equal(path.basename(alone.rootDir), "02-instructions");
  });

  it("links the pictures and links of a downloaded text file by its path in the repository", () => {
    const folder = [...MODULE, "labs", "01-instructions"];
    assert.equal(read(...folder, "demo-one.md"), "[guide](README.md) [overview](a-readme.md) ![shot](images/a.png) notes\n");
    assert.equal(read(...folder, "images", "a.png"), "png");
    assert.equal(read(...folder, "README.md"), "# One\n[steps](demo-one.md)\n");
    assert.equal(read(...folder, "a-readme.md"), "# Overview\n");
    assert.match(read(...MODULE, "knowledge.md"), /\[steps\]\(labs\/01-instructions\/demo-one\.md\)/);
  });
});

describe("text files inside a starter or solution folder", () => {
  let server: http.Server;
  let client: ClassBuilderClient;
  let dir: string;
  const README = [
    "Run [it](run.md), see [gone](missing.md) and [here](./).",
    "Back to [the lab](../lab-01.md), the [solution](../lab-01-solution/app.txt) and [CI](../../../.github/ci.yml).",
    "![shot](../images/a.png) ![post](/images/posts/b.png)",
    "",
  ].join("\r\n");
  const item = {
    id: "l1",
    sequence: 1,
    slug: "lab-01",
    title: "One",
    downloads: [download("starter", "lab-01", "labs/m/lab-01.zip"), download("solution", "lab-01-solution", "labs/m/lab-01-solution.zip")],
  };
  const mod = { id: "m1", sequence: 1, slug: "m", title: "M", courseId: "c1", courseSlug: "c", knowledgeMarkdown: "", mediaRoot: "k/x/classes/c/", labs: [item], demos: [] };

  /** An archive of one folder with one file. */
  const packed = (name: string) => {
    const whole = zip(`${name}/README.md`);
    const data = Buffer.from(name === "lab-01" ? README : "app\n");
    const file = Buffer.from(name === "lab-01" ? `${name}/notes.md` : `${name}/app.txt`);
    const head = Buffer.from(whole.subarray(0, 30));
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(file.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(file.length, 28);
    const local = Buffer.concat([head, file, data]);
    const directory = Buffer.concat([entry, file]);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(local.length, 16);
    return Buffer.concat([local, directory, end]);
  };

  before(async () => {
    server = http.createServer((req, res) => {
      const url = req.url!;
      const json = (body: unknown) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      if (url === "/api/courses/c1") return json({ id: "c1", slug: "c", modules: [mod], mediaRoot: "k/x/classes/c/" });
      if (url === "/api/courses/c1/metadata") return json({ modules: [{ number: 1, labs: [{ guide: "labs/m/lab-01.md" }] }] });
      if (url === "/api/modules/m1") return json(mod);
      if (url === "/api/labs/l1") return json({ id: "l1", moduleId: "m1", title: "One", markdownContent: "[start](lab-01/notes.md)\n" });
      if (url === "/media/k/x/classes/c/labs/m/images/a.png") return res.writeHead(200).end("png");
      const name = /\/downloads\/.*\/([^/]+)\.zip$/.exec(url)?.[1];
      if (name) return res.writeHead(200).end(packed(name));
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    client = new ClassBuilderClient({ session: { serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, authMode: "none" } });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "class-teacher-test-links-"));
    await downloadModule(client, "c", "m1", dir);
  });

  after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("changes only the links that leave the folder, also where the folder is stripped", () => {
    const lab = path.join(dir, "c", "m", "labs", "lab-01");
    // The starter folder is named like the lab, so its files lie beside the guide.
    const text = fs.readFileSync(path.join(lab, "notes.md"), "utf8");
    assert.equal(
      text,
      [
        "Run [it](run.md), see [gone](missing.md) and [here](./).",
        "Back to [the lab](README.md), the [solution](lab-01-solution/app.txt) and CI.",
        "![shot](images/a.png) ![post](/images/posts/b.png)",
        "",
      ].join("\r\n"),
    );
    assert.equal(fs.readFileSync(path.join(lab, "README.md"), "utf8"), "[start](notes.md)\n");
    assert.equal(fs.readFileSync(path.join(lab, "images", "a.png"), "utf8"), "png");
  });
});

describe("markdown links", () => {
  const drop = (text: string) => rewriteLinks(text, () => null);
  const move = (text: string) => rewriteLinks(text, (target) => `new/${target}`);

  it("handles an image inside a link, a title and brackets in an address", () => {
    assert.equal(move('[![i](a.png)](b.md "t")'), '[![i](new/a.png)](new/b.md "t")');
    assert.equal(move("[x](<my file (1).md>)"), "[x](new/my%20file%20%281%29.md)");
  });

  it("keeps the words of a link and the alt text of an image", () => {
    assert.equal(drop("[![alt](a.png)](b.md) and [the `x` file](x.md)"), "alt and the `x` file");
  });

  it("finds the first definition also in the second text it reads", () => {
    const text = "See [the guide][g].\n\n[g]: ../guide.md\n[h]: https://example.com\n";
    for (let run = 0; run < 2; run++) assert.equal(rewriteLinks(text, () => "b.md"), text.replace("../guide.md", "b.md"));
  });

  it("leaves code of every kind alone", () => {
    const code = "    [a](a.md)\n\n~~~\n[b](b.md)\n~~~\n<!-- [c](c.md) -->\n``[d](d.md) ` ``\n";
    assert.equal(drop(code), code);
  });

  it("rewrites a link in a list continuation and after an unmatched backtick", () => {
    assert.equal(drop("- item\n\n    [a](a.md)\n"), "- item\n\n    a\n");
    assert.equal(drop("a ` b\n\n[a](a.md) `c`\n"), "a ` b\n\na `c`\n");
  });
});
