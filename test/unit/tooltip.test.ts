import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { PageState, renderClassesPage } from "../../src/classesPage";
import type { ModuleView } from "../../src/classViews";
import { downloadWords } from "../../src/resources";
import { El, all, declarations, message, one, parse, text, texts } from "../dom";

const server = "https://class-builder-mcp.integrations.at";
const file = (kind: string, name: string) => ({ kind, name, url: `k/s/${name}` });

const agents: ModuleView = {
  title: "Agents",
  sequence: 1,
  moduleId: "m1",
  classPage: true,
  assets: true,
  shown: { current: "teaching", contentHtml: "<p>Text</p>" },
  resources: {
    courseTitle: "Class",
    teachings: [{ id: "m1", number: 1, title: "Agents" }],
    teaching: "Text",
    demos: [{ id: "d1", sequence: 3, slug: "demo-3", title: "Call a <tool>", downloads: [file("starter", "starter"), file("file", "run.sh")] }],
    labs: [
      { id: "l1", sequence: 1, slug: "lab-1", title: "Explore AI Agent development", downloads: [file("solution", "solution")] },
      { id: "l2", sequence: 2, slug: "lab-2", title: "Develop an AI agent", downloads: [file("file", "Setup.ps1")] },
    ],
    media: { root: `${server}/media/`, demos: {}, labs: {} },
  },
};

const render = (state: PageState) => parse(renderClassesPage(state, "n1", "<svg></svg>"));
const moduleState = (view: ModuleView): PageState => ({ kind: "module", view, back: "Class", server });
const page = render(moduleState(agents));
const css = all(page, "style").map(text).join("");
const script = all(page, "script").map(text).join("");

/** The tooltips in page order, both lines joined with a slash. */
const tips = (doc: El) => all(doc, "[data-tip]").map(({ attrs }) => (attrs["data-tip-sub"] ? `${attrs["data-tip"]} / ${attrs["data-tip-sub"]}` : attrs["data-tip"]));
const names = (doc: El) => all(doc, "button").map((b) => b.attrs["aria-label"]);

describe("tooltips", () => {
  it("writes a kind in lower case and a file name as it is", () => {
    assert.deepEqual(downloadWords([file("starter", "starter"), file("solution", "solution")]), ["starter", "solution"]);
    assert.deepEqual(downloadWords([file("solution", "One.zip"), file("solution", "Two.zip"), file("file", "Run.sh")]), ["One.zip", "Two.zip", "Run.sh"]);
  });

  it("names the file and its demo or lab, the assets, the pane toggle and the rail", () => {
    assert.deepEqual(tips(page), [
      "My Learnings / All classes",
      "Collapse navigation / Alt+Shift+B",
      "Download files / Demo 3: Call a <tool>, 2 files",
      "Download solution / Lab 1: Explore AI Agent development",
      "Download Setup.ps1 / Lab 2: Develop an AI agent",
      "Files of all demos and labs of this class / Unpacked into your workspace folder",
      "Expand navigation / Alt+Shift+B",
      "My Learnings / All classes",
      "Teachings / 1 teaching",
      "Demos / 1 demo",
      "Labs / 2 labs",
    ]);
    for (const name of ["Download solution, Lab 1: Explore AI Agent development", "Labs, 2 labs"]) assert.ok(names(page).includes(name), name);
  });

  it("draws a menu of names only, each on one line, with lines between them", () => {
    const items = all(page, "[role=menu] [role=menuitem]");
    assert.deepEqual(items.map(text), ["Starter", "run.sh"]);
    assert.deepEqual(items.map((i) => i.attrs["aria-label"]), ["Download starter, Demo 3: Call a <tool>", "Download run.sh, Demo 3: Call a <tool>"]);
    assert.deepEqual(items.map(message), [0, 1].map((at) => ({ type: "download", kind: "demo", id: "d1", file: at })));
    assert.equal(items.some((i) => "data-tip" in i.attrs), false);
    const menu = declarations(css, ".menu");
    assert.deepEqual(
      [menu.position, menu.width, menu["max-width"], menu["max-height"], menu["overflow-y"]],
      ["fixed", "max-content", "calc(100vw - 16px)", "calc(100vh - 16px)", "auto"],
    );
    const row = declarations(css, ".menu button");
    assert.deepEqual([row.height, row["white-space"], row["text-overflow"]], ["26px", "nowrap", "ellipsis"]);
    assert.equal(declarations(css, ".menu button+button")["border-top"], "1px solid var(--line)");
  });

  it("takes starter and solution with one press and no menu, with every other file of the entry", () => {
    const pair: ModuleView = {
      ...agents,
      resources: {
        ...agents.resources,
        demos: [],
        labs: [{ id: "l1", sequence: 1, slug: "lab-1", title: "Both", downloads: [file("starter", "starter"), file("solution", "solution"), file("file", "a.txt")] }],
      },
    };
    const doc = render(moduleState(pair));
    assert.ok(tips(doc).includes("Download starter and solution / Lab 1: Both"));
    assert.equal(all(doc, "[data-menu]").length + all(doc, "[role=menuitem]").length, 0);
    assert.deepEqual(message(one(doc, "button[data-tip=Download starter and solution]")), { type: "download", kind: "lab", id: "l1" });
  });

  it("has a way home left of the collapse button and below the expand button", () => {
    const controls = names(page).filter((name) => /^(My Learnings, all classes|Collapse navigation|Expand navigation)$/.test(name));
    assert.deepEqual(controls, ["My Learnings, all classes", "Collapse navigation", "Expand navigation", "My Learnings, all classes"]);
    const home = all(page, "button[data-tip=My Learnings]");
    assert.deepEqual(home.map(message), [{ type: "home" }, { type: "home" }]);
  });

  it("names the current teaching in the closed header of Teachings, the first one without it, and in no other header", () => {
    const teachings = [{ id: "m0", number: 1, title: "First" }, { id: "m1", number: 2, title: "Skills <& more>" }];
    const shows = (moduleId: string, current: string) =>
      render(moduleState({ ...agents, moduleId, shown: { current, contentHtml: "" }, resources: { ...agents.resources, teachings } }));
    assert.deepEqual(texts(shows("m1", "lab:l1"), "[data-section=teachings] summary .now"), ["Skills <& more>"]);
    assert.deepEqual(texts(shows("m1", "lab:l1"), "[data-section=teachings] summary h2"), ["Teachings"]);
    assert.deepEqual(texts(shows("other", "teaching"), "summary .now"), ["First"]);
    assert.equal(all(page, "summary .now").length, 1);
    assert.equal(declarations(css, ".section[open] .now").display, "none");
    const now = declarations(css, ".now");
    assert.deepEqual([now.overflow, now["white-space"], now["text-overflow"]], ["hidden", "nowrap", "ellipsis"]);
  });

  it("draws a line over the full width below the user row", () => {
    const row = declarations(css, ".account");
    assert.deepEqual([row.margin, row.padding, row["border-bottom"]], ["0 -24px 16px", "0 24px 16px", "1px solid var(--line)"]);
    assert.equal(declarations(css, "body").padding, "24px", "the row reaches over the padding of the page");
  });

  it("keeps on the class page only the tooltips that say more than the page", () => {
    const doc = render({
      kind: "class",
      back: "Classes",
      server,
      view: {
        title: "Class",
        tags: [],
        descriptionHtml: "",
        audienceHtml: [],
        prerequisitesHtml: [],
        setup: [],
        facts: [
          { value: 2, label: "Days" },
          { value: "900 EUR", label: "Daily rate", tooltip: "900 EUR per day, excl. VAT" },
          { value: "50 EUR", label: "Material", tooltip: "50 EUR" },
        ],
        modules: [{ id: "m1", sequence: 1, slug: "one", title: "Agents", slideCount: 2, labCount: 1, demoCount: 1, labs: [], demos: [] }],
        quiz: { questionCount: 5, url: `${server}/quiz` },
      },
    });
    assert.deepEqual(tips(doc), ["Daily rate / 900 EUR per day, excl. VAT", "Open this module / Module 1: Agents", "Start the quiz"]);
  });

  it("leaves no title attribute to the browser", () => {
    assert.equal(all(page, "*").some((el) => "title" in el.attrs), false);
    assert.equal(/\.title\s*=(?!=)|setAttribute\("title"/.test(script), false);
    assert.ok(script.includes('button.dataset.tip = "Copy code to the clipboard"'));
  });
});
