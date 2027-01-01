import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { fill, join, pageFile, raw } from "../../src/template";
import { all, one, parse, text } from "../dom";

const hostile = `<b>"A" & 'B'</b> $& $'`;

describe("fill", () => {
  it("escapes what goes into a slot, in a text and in an attribute", () => {
    const doc = parse(fill("link", { url: hostile, text: hostile }).text);
    assert.equal(one(doc, "a").attrs.href, hostile);
    assert.equal(text(one(doc, "a")), hostile);
    assert.equal(all(doc, "b").length, 0);
  });

  it("puts HTML that is marked as such in as it is, one or several", () => {
    assert.equal(text(one(parse(fill("item", { content: raw("<b>x</b>") }).text), "b")), "x");
    const list = parse(fill("list", { items: [fill("item", { content: "a" }), fill("item", { content: "<i>" })] }).text);
    assert.deepEqual(all(list, "li").map(text), ["a", "<i>"]);
    assert.equal(join([raw("a"), raw("b")]).text, "ab");
  });

  it("leaves out an attribute without a value, and writes a boolean one only when it is true", () => {
    const row = (values: object) => one(parse(fill("row", { id: undefined, current: undefined, message: "{}", content: "", ...values }).text), "button").attrs;
    assert.deepEqual(Object.keys(row({})), ["type", "class", "data-msg"]);
    assert.equal(row({ id: "" })["data-id"], "");
    const rail = (inert: boolean) => one(parse(fill("rail", { inert, toggle: "", home: "", buttons: "" }).text), "nav").attrs;
    assert.equal("inert" in rail(false), false);
    assert.equal("inert" in rail(true), true);
  });

  it("fails for a template it does not have and for a slot without a value", () => {
    assert.throws(() => fill("nothing"), /No template nothing/);
    assert.throws(() => fill("link", { url: "a" }), /no value for text/);
  });

  it("keeps the style sheets and scripts of the page in files that cannot end their element early", () => {
    for (const file of ["page.css", "blocks.css", "tooltip.css"]) assert.equal(pageFile(file).includes("</style"), false, file);
    for (const file of ["images.js", "page.js", "tooltip.js", "blocks.js"]) {
      assert.equal(pageFile(file).includes("</script"), false, file);
      assert.doesNotThrow(() => new Function(pageFile(file)), file);
    }
  });
});
