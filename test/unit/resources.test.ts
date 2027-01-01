import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import type { ClassBuilderClient, CourseDetail, ModuleDetail } from "../../src/classClient";
import { renderClassesPage } from "../../src/classesPage";
import { ModuleView, guideView, moduleView } from "../../src/classViews";
import {
  Resources,
  chosenSection,
  collapsedFromSaved,
  downloadLabels,
  loadResources,
  railCount,
  railEntries,
  shownSections,
} from "../../src/resources";
import { sanitizeHtml } from "../../src/sanitize";
import { blockText, markMermaid, withoutFrontMatter } from "../../src/textBlocks";
import { El, all, elements, hasClass, message, one, parse, text, texts } from "../dom";

const server = "https://class-builder-mcp.integrations.at";

const demo = { id: "d1", sequence: 1, slug: "demo-1", title: "Demo <one>", downloads: [{ kind: "file", name: "run.sh", url: "k/s/run.sh" }] };
const lab = {
  id: "l1",
  sequence: 1,
  slug: "lab-1",
  title: "Lab one",
  downloads: [
    { kind: "starter", name: "a.zip", url: "k/s/a.zip" },
    { kind: "solution", name: "b.zip", url: "k/s/b.zip" },
  ],
};

const view = (resources: Resources, extra: Partial<ModuleView> = {}): ModuleView => ({
  title: "Introduction",
  sequence: 1,
  moduleId: "m1",
  classPage: true,
  resources,
  assets: false,
  shown: { current: "demo:d1", contentHtml: "<p>text</p>" },
  ...extra,
});

const intro: ModuleDetail = {
  id: "m1",
  sequence: 1,
  slug: "01-intro",
  title: "Introduction",
  knowledgeMarkdown: "# Intro",
  courseId: "c1",
  courseSlug: "demo-class",
  demos: [demo],
  labs: [lab],
  slides: [{ sequence: 1, narrationText: "First said" }, { sequence: 2, narrationText: "" }, { sequence: 3, narrationText: "Then said" }],
};
const course = { id: "c1", slug: "demo-class", title: "Demo Class", mediaRoot: "k/key/classes/demo-class/", modules: [intro, { id: "m2", sequence: 2, slug: "02-more", title: "More" }] } as unknown as CourseDetail;
const root = `${server}/media/k/key/classes/demo-class/`;

const client = (files: Record<string, string>, metadata: object = {}) =>
  ({
    serverUrl: server,
    getCourseMetadata: async () => metadata,
    downloadMedia: async (url: string) => {
      const body = files[url.slice(root.length)];
      if (body === undefined) throw new Error(`404 ${url}`);
      return { buffer: Buffer.from(body), filename: "f", contentType: "text/plain" };
    },
  }) as unknown as ClassBuilderClient;

const teachFile = JSON.stringify({
  modules: [
    {
      id: "01-intro",
      number: 1,
      title: "Intro taught",
      transcript: "t.md",
      videos: [{ title: "Video A", paragraphs: [{ start: 0 }, { start: 60 }], slides: [{ paragraph: 0 }, { paragraph: 1 }, { paragraph: 1 }], demos: [{ title: demo.title, guide: "../demos/taught.md" }] }],
    },
  ],
});
const transcript = "# Intro\n\n## Video A\n\nOne\nline.\n\nTwo.\n";

describe("loadResources", () => {
  it("joins the module's parts to one teaching and lists the class's modules", async () => {
    const r = await loadResources(client({}), intro, course);
    assert.equal(r.teaching, "First said\n\nThen said");
    assert.deepEqual(r.teachings, [{ id: "m1", number: 1, title: "Introduction" }, { id: "m2", number: 2, title: "More" }]);
    assert.deepEqual(r.media, { root, teaching: undefined, demos: {}, labs: {} });
    assert.equal((await loadResources(client({}), { ...intro, slides: [] }, course)).teaching, "# Intro");
  });

  it("takes the teaching and the titles from the .teach file, each paragraph once", async () => {
    const r = await loadResources(client({ "teach/c.teach": teachFile, "teach/t.md": transcript }, { teach: "teach/c.teach" }), intro, course);
    assert.equal(r.teaching, "One line.\n\nTwo.");
    assert.deepEqual(r.teachings, [{ id: "m1", number: 1, title: "Intro taught" }]);
    assert.equal(r.media.teaching, `${root}teach/t.md`);
    assert.deepEqual(r.media.demos, { d1: `${root}demos/taught.md` });
  });

  it("knows where each guide is written from the class's manifest", async () => {
    const modules = [{ id: "01-intro", knowledge: "docs/intro.md", demos: [{ guide: "demos/01/a demo/readme.md" }], labs: [{ guide: "labs/01/readme.md" }] }];
    const r = await loadResources(client({}, { modules }), { ...intro, slides: [] }, course);
    assert.deepEqual(r.media, { root, teaching: `${root}docs/intro.md`, demos: { d1: `${root}demos/01/a%20demo/readme.md` }, labs: { l1: `${root}labs/01/readme.md` } });
  });
});

describe("the Resources pane", () => {
  const teachings = [{ id: "m1", number: 1, title: "Intro" }, { id: "m2", number: 2, title: "More" }];
  const resources: Resources = { courseTitle: "Demo <Class>", teachings, teaching: "said", demos: [demo], labs: [lab], media: { root, demos: {}, labs: {} } };

  const module = (v: ModuleView, back = "Class") => parse(moduleView(v, back));

  it("heads the sections with the class title, a button to the class page where there is one", () => {
    const head = (doc: El) => {
      const [title, first] = elements(one(doc, ".resources-body"));
      assert.equal(title.tag, "h3");
      assert.equal(text(title), "Demo <Class>");
      assert.equal(first.attrs["data-section"], "teachings");
      return all(title, "button");
    };
    assert.deepEqual(head(module(view(resources))).map(message), [{ type: "back" }]);
    assert.deepEqual(head(module(view(resources, { classPage: false }), "My Learnings")), []);
  });

  it("has Teachings, Demos and Labs, each only when there is an entry", () => {
    assert.deepEqual(shownSections(resources).map((s) => s.title), ["Teachings", "Demos", "Labs"]);
    assert.deepEqual(shownSections({ ...resources, demos: [] }).map((s) => s.title), ["Teachings", "Labs"]);
  });

  it("lists the modules as teaching entries, without a download, the shown one marked", () => {
    const doc = module(view(resources, { shown: { current: "teaching", contentHtml: "" } }));
    const section = one(doc, "details[data-section=teachings]");
    assert.equal("open" in section.attrs, false, "collapsed by default");
    const [shown, other] = all(section, "button");
    assert.equal(all(section, "button").length, 2, "one entry per module and no download");
    assert.deepEqual([shown.attrs["data-id"], shown.attrs["aria-current"]], ["teaching", "true"]);
    assert.deepEqual(texts(other, "span"), ["2", "More"]);
    assert.equal(other.attrs["aria-current"], undefined);
    assert.deepEqual([message(shown), message(other)], [{ type: "choose", choice: { kind: "teaching" } }, { type: "module", id: "m2" }]);
  });

  it("has one rail button per shown section with its count, and marks the section of the chosen entry", () => {
    assert.deepEqual(
      railEntries(resources, "labs").map((e) => [e.section.key, e.count, e.active]),
      [
        ["teachings", 2, false],
        ["demos", 1, false],
        ["labs", 1, true],
      ],
    );
    assert.deepEqual([railCount(99), railCount(100)], ["99", "99+"]);
    assert.deepEqual(["teaching", "demo:d1", "lab:l1", ""].map(chosenSection), ["teachings", "demos", "labs", undefined]);
  });

  it("is expanded unless it was left collapsed", () => {
    assert.deepEqual([undefined, false, "true", true].map(collapsedFromSaved), [false, false, false, true]);
    // The part that is not on show is inert, and each part has the control that shows the other one.
    const state = (doc: El) => {
      const pane = one(doc, "aside#resources");
      const toggles = all(pane, "button[data-collapse]").map((b) => [b.attrs["aria-label"], b.attrs["aria-expanded"]]);
      return [hasClass(pane, "collapsed"), "inert" in one(pane, ".full").attrs, "inert" in one(pane, "nav").attrs, toggles];
    };
    const toggles = [["Collapse navigation", "true"], ["Expand navigation", "false"]];
    assert.deepEqual(state(module(view(resources))), [false, false, true, toggles]);
    const closed = module(view(resources, { collapsed: true }));
    assert.deepEqual(state(closed), [true, true, false, toggles]);
    const rail = all(closed, "nav button[data-rail]");
    assert.deepEqual(rail.map((b) => b.attrs["data-rail"]), ["teachings", "demos", "labs"]);
    const labs = rail[2].attrs;
    assert.deepEqual([labs["aria-label"], labs["data-tip"], labs["data-tip-sub"], labs["aria-current"]], ["Labs, 1 lab", "Labs", "1 lab", undefined]);
    assert.equal(rail[1].attrs["aria-current"], "true");
  });

  it("shows numbered entries with their downloads, escaped, and one menu for several files", () => {
    const doc = module(view(resources));
    assert.deepEqual(texts(doc, "button[data-id=demo:d1] span"), ["1", "Demo <one>"]);
    assert.equal(one(doc, "button[data-id=demo:d1]").attrs["aria-current"], "true");
    assert.equal(all(doc, "one").length, 0, "the title is text, not markup");
    assert.equal(all(doc, "details[data-section]").length, 3);
    assert.equal(all(doc, "[data-menu]").length, 0, "starter and solution are taken together");
    const pair = one(doc, "[data-section=labs] button[aria-label=Download starter and solution, Lab 1: Lab one]");
    assert.deepEqual([pair.attrs["data-tip"], pair.attrs["data-tip-sub"]], ["Download starter and solution", "Lab 1: Lab one"]);
    const two = { ...lab, downloads: [{ kind: "file", name: "x.ipynb", url: "k/s/x" }, { kind: "file", name: "y.ipynb", url: "k/s/y" }] };
    assert.equal(all(module(view({ ...resources, labs: [two] })), "[data-menu]").length, 1);
    const assets = (d: El) => all(d, "button").filter((b) => text(b) === "Download all class assets").map(message);
    assert.deepEqual(assets(doc), []);
    assert.deepEqual(assets(module(view(resources, { assets: true }))), [{ type: "downloadAll" }]);
  });

  it("puts Next at the right end of a guide, also without Previous", () => {
    const steps = (previous?: string, next?: string) =>
      all(parse(guideView("demo", 1, "", previous, next)), "button").map((b) => [text(b), hasClass(b, "next"), message(b)]);
    const to = (id: string) => ({ type: "choose", choice: { kind: "demo", id } });
    assert.deepEqual(steps(undefined, "d2"), [["Next demo", true, to("d2")]]);
    assert.deepEqual(steps("d1"), [["Previous demo", false, to("d1")]]);
    assert.deepEqual(steps(), []);
  });

  it("names several files of one kind by their names", () => {
    assert.deepEqual(downloadLabels([{ kind: "file", name: "x" }, { kind: "file", name: "y" }]), ["x", "y"]);
    assert.deepEqual(downloadLabels([{ kind: "starter", name: "s" }, { kind: "file", name: "f" }]), ["Starter", "f"]);
  });

  it("allows images from the server and https on a module page, and scripts only with the nonce", () => {
    const doc = parse(renderClassesPage({ kind: "module", view: view(resources), back: "Class", server }, "abc", "<svg ></svg>"));
    assert.equal(
      one(doc, "meta[http-equiv=Content-Security-Policy]").attrs.content,
      `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-abc'; img-src ${server} https:;`,
    );
    const scripts = all(doc, "script");
    assert.deepEqual(scripts.map((s) => s.attrs.nonce), scripts.map(() => "abc"));
    assert.equal(all(one(doc, "body"), "*").some((el) => Object.keys(el.attrs).some((name) => name === "style" || name.startsWith("on"))), false);
  });
});

describe("the blocks of a text", () => {
  const source = "flowchart TD\n  A[&quot;one&lt;br/&gt;two&quot;] --&gt; B";
  const block = `<pre class="mermaid">${source}</pre>`;

  it("finds a Mermaid block as VS Code and as plain Markdown write it", () => {
    for (const written of [
      `<pre><div class="mermaid">${source}</div></pre>`,
      `<div><div class="mermaid">${source}</div></div>`,
      `<pre><code class="language-mermaid">${source}</code></pre>`,
      `<pre>\n<code class="hljs language-mermaid">${source}</code>\n</pre>`,
    ])
      assert.equal(markMermaid(`<p>a</p>${written}<p>b</p>`), `<p>a</p>${block}<p>b</p>`, written);
    const other = '<pre><code class="language-mermaidish">x</code></pre><pre><code>mermaid</code></pre><p><code class="language-mermaid">x</code></p>';
    assert.equal(markMermaid(other), other);
    assert.equal(markMermaid(sanitizeHtml(`<pre style="all: unset;"><div class="mermaid">${source}</div></pre>`, { server })), block);
  });

  it("copies a block as it reads, without the empty line at its end", () => {
    assert.equal(blockText("az group create \\\n  --name x\n\n"), "az group create \\\n  --name x");
    assert.equal(blockText("  a\r\n\tb\r\n"), "  a\r\n\tb");
  });
});

describe("sanitizeHtml", () => {
  const clean = (html: string, base?: string) => sanitizeHtml(html, { server, base });

  it("drops scripts, handlers, frames and script addresses", () => {
    assert.equal(clean('<p onclick="x()" style="a">a<script>alert(1)</script></p><iframe src="https://e.com">no</iframe>'), "<p>a</p>");
    assert.equal(clean('<a href="javascript:alert(1)">a</a><a href="&#106;avascript:x">b</a><img src="data:text/html,x" onerror="y">'), "<a>a</a><a>b</a>");
    assert.equal(clean('<a href="command:workbench.action.closeWindow">c</a><form action="x"><button data-msg="{}">d</button></form>', `${server}/media/c/`), "<a>c</a>d");
    assert.equal(clean("<scr<b>ipt>x"), "&lt;scr<b>ipt>x");
    assert.equal(clean('<img alt="a>b" src=x<y>').includes("<y>"), false);
  });

  it("keeps the text elements, task boxes and safe addresses", () => {
    assert.equal(clean('<h2 id="a" data-line="1">T</h2><input type="checkbox" checked>'), '<h2>T</h2><input checked="" type="checkbox" disabled>');
    assert.equal(clean('<a href="https://e.com/?a=1&amp;b=2">x</a><img src="/media/a.png" alt="&quot;">'), `<a href="https://e.com/?a=1&amp;b=2">x</a><img src="${server}/media/a.png" alt="&quot;">`);
    assert.equal(clean('<img src="pic.png">', `${server}/media/k/s/setup/guide.md`), `<img src="${server}/media/k/s/setup/pic.png">`);
    assert.equal(clean('<img src="pic.png">'), "");
  });

  it("resolves a picture however the class writes it", () => {
    const root = `${server}/media/k/s/classes/x/`;
    const src = (written: string, base: string | undefined = `${root}demos/01/one/readme.md`) =>
      /src="([^"]*)"/.exec(sanitizeHtml(`<img alt="a" src="${written}">`, { server, base, root }))?.[1];
    assert.equal(src("shot.png"), `${root}demos/01/one/shot.png`);
    assert.equal(src("../../pptx/images/01-01-project-endpoint.svg"), `${root}demos/pptx/images/01-01-project-endpoint.svg`);
    assert.equal(src("..\\images\\a.png"), `${root}demos/01/images/a.png`);
    assert.equal(src("my shot.png"), `${root}demos/01/one/my%20shot.png`);
    assert.equal(src("my%20shot.png"), `${root}demos/01/one/my%20shot.png`);
    assert.equal(src("a&amp;b.png"), `${root}demos/01/one/a&amp;b.png`);
    assert.equal(src("/_images/a.svg"), `${root}_images/a.svg`);
    assert.equal(src("/media/classes/x/a.png"), `${root}a.png`);
    assert.equal(src("/media/k/other/classes/x/a.png"), `${server}/media/k/other/classes/x/a.png`);
    assert.equal(src("https://e.com/a.png"), "https://e.com/a.png");
    for (const none of ["data:image/png;base64,AA", "javascript&colon;x", "&#106;avascript:x", "//e.com/a.png"]) assert.equal(src(none), undefined, none);
  });
});

describe("the front matter of a guide", () => {
  it("goes, so that the lab opens with its title", () => {
    const lab = "---\r\nlab:\r\n    title: 'Explore a project'\r\n    description: 'Learn how.'\r\n---\r\n\r\n# Explore a project\r\n\r\n---\r\n\r\nText";
    assert.equal(withoutFrontMatter(lab), "\r\n# Explore a project\r\n\r\n---\r\n\r\nText");
  });

  it("leaves a text alone that has none, one that opens with a rule too", () => {
    for (const text of ["# Title\n\nText", "---\n\n# Title\n\n---\nText", "Text\n\n---\nlab: 1\n---\n"]) assert.equal(withoutFrontMatter(text), text);
  });
});
