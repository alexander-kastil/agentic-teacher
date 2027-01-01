import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { PageState, classImage, renderClassesPage } from "../../src/classesPage";
import { El, all, elements, hasClass, one, parse, text, texts } from "../dom";

const server = "https://class-builder-mcp.integrations.at";
const mark = fs.readFileSync(path.join(__dirname, "..", "..", "..", "media", "teacher-mark.svg"), "utf8").trim();
const page = (state: PageState, nonce = "n") => parse(renderClassesPage(state, nonce, mark));
const csp = (doc: El) => one(doc, "meta[http-equiv=Content-Security-Policy]").attrs.content;
/** What stands on the page, without the scripts. */
const shown = (doc: El) => elements(one(doc, "body")).filter((el) => el.tag !== "script");

describe("classImage", () => {
  it("builds the address from a media path, a signed path and a full address", () => {
    assert.equal(classImage(server, "/media/k/sig/classes/a/hero.webp"), `${server}/media/k/sig/classes/a/hero.webp`);
    assert.equal(classImage(server, "k/sig/classes/a/hero.webp"), `${server}/media/k/sig/classes/a/hero.webp`);
    assert.equal(classImage(server, "https://images.example.com/a b.png"), "https://images.example.com/a%20b.png");
    assert.equal(classImage("http://127.0.0.1:5080", "/media/a.png"), "http://127.0.0.1:5080/media/a.png");
  });

  it("has no image for a class without one, and none for an address that cannot be loaded", () => {
    for (const none of [null, undefined, "", "https://a;b.example.com/x.png", "https://[broken/x.png"]) assert.equal(classImage(server, none), undefined, String(none));
  });
});

describe("renderClassesPage", () => {
  it("shows a card with image and title per class, and the mark where there is no image", () => {
    const doc = page({ kind: "classes", classes: [{ title: "With", image: `${server}/media/a.png` }, { title: "Without" }] });
    const [withImage, without] = all(doc, "li.card");
    assert.deepEqual(texts(doc, "li.card h2"), ["With", "Without"]);
    assert.equal(withImage.attrs.tabindex, "0");
    assert.equal(without.attrs.tabindex, "0");
    assert.equal(one(doc, "img").attrs.src, `${server}/media/a.png`);
    assert.equal(one(withImage, "img").attrs.alt, "With");
    // The mark stands in for a picture that fails to load, and for a class without one.
    assert.equal(one(withImage, "svg").attrs["aria-label"], "With");
    assert.equal(one(without, "svg[role=img]").attrs["aria-label"], "Without");
    assert.deepEqual([hasClass(one(withImage, "div.image"), "missing"), hasClass(one(without, "div.image"), "missing")], [false, true]);
  });

  it("escapes titles, image addresses and error messages", () => {
    const title = `<b>"A" & 'B'</b> $& $'`;
    const doc = page({ kind: "classes", classes: [{ title, image: `${server}/media/a.png?x=1&y=2` }] });
    assert.equal(text(one(doc, "h2")), title);
    assert.equal(one(doc, "img").attrs.alt, title);
    assert.equal(one(doc, "svg").attrs["aria-label"], title);
    assert.equal(one(doc, "img").attrs.src, `${server}/media/a.png?x=1&y=2`);
    assert.equal(all(doc, "b").length, 0);
    const error = page({ kind: "error", message: "<img src=x>" });
    assert.equal(text(one(error, "[role=alert]")), "Could not load My Learnings: <img src=x>");
    assert.equal(all(error, "img").length, 0);
  });

  it("allows images only from the servers the classes name, and scripts only with the nonce", () => {
    const doc = page(
      {
        kind: "classes",
        classes: [
          { title: "a", image: `${server}/media/a.png` },
          { title: "b", image: `${server}/media/b.png` },
          { title: "c", image: "https://images.example.com/c.png" },
          { title: "d" },
        ],
      },
      "abc",
    );
    assert.equal(csp(doc), `default-src 'none'; style-src 'nonce-abc'; script-src 'nonce-abc'; img-src ${server} https://images.example.com;`);
    const loaded = [...all(doc, "script"), ...all(doc, "style")];
    assert.ok(loaded.length >= 3);
    assert.deepEqual(loaded.map((el) => el.attrs.nonce), loaded.map(() => "abc"));
    const attributes = all(one(doc, "body"), "*").flatMap((el) => Object.keys(el.attrs));
    assert.equal(attributes.some((name) => name === "style" || name.startsWith("on")), false);
    assert.equal(csp(page({ kind: "signedOut" }, "abc")).includes("img-src"), false);
  });

  it("has one Sign In button when signed out, and words for loading, no classes and a failure", () => {
    const signedOut = page({ kind: "signedOut" });
    assert.deepEqual(texts(signedOut, "button"), ["Sign In"]);
    assert.equal(one(signedOut, "button").attrs.id, "sign-in");
    const words = (state: PageState) => shown(page(state)).map((el) => [el.attrs.role, text(el)]);
    assert.deepEqual(words({ kind: "loading" }), [["status", "Loading My Learnings..."]]);
    assert.deepEqual(words({ kind: "classes", classes: [] }), [[undefined, "My Learnings is empty."]]);
    assert.deepEqual(words({ kind: "error", message: "500: down" }), [["alert", "Could not load My Learnings: 500: down"]]);
    const below = page({ kind: "loading", back: "Class" });
    assert.equal(one(below, "button.back").attrs["aria-label"], "Back to class");
    assert.equal(one(below, "[role=status]").attrs["aria-label"], "Loading");
  });

  const signedIn = (account: { name?: string }) => {
    const states: PageState[] = [
      { kind: "loading", account },
      { kind: "error", message: "down", account },
      { kind: "classes", classes: [], account },
      { kind: "classes", classes: [{ title: "a" }], account },
    ];
    return states.map((state) => shown(page(state))[0]);
  };
  const rowOf = (row: El) => [hasClass(row, "account"), texts(row, "span"), texts(row, "button"), all(row, "button").map((b) => b.attrs.id)];

  it("names the signed-in user and offers Sign Out on top of every signed-in state", () => {
    for (const row of signedIn({ name: "Ada Example" })) assert.deepEqual(rowOf(row), [true, ["Ada Example"], ["Sign Out"], ["sign-out"]]);
  });

  it("shows Sign Out alone when the session has no name", () => {
    for (const account of [{}, { name: "" }]) for (const row of signedIn(account)) assert.deepEqual(rowOf(row), [true, [], ["Sign Out"], ["sign-out"]]);
  });

  it("escapes the name of the user", () => {
    const [row] = signedIn({ name: `<b>"A" & 'B'</b>` });
    assert.deepEqual(texts(row, "span"), [`<b>"A" & 'B'</b>`]);
    assert.equal(all(row, "b").length, 0);
  });
});
