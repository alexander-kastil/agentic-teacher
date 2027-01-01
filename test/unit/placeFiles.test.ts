import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { findChanged, placeFiles } from "../../src/placeFiles";

describe("placeFiles", () => {
  let base: string;
  let stage: string;
  let dest: string;
  const write = (dir: string, rel: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  };
  const read = (rel: string) => fs.readFileSync(path.join(dest, rel), "utf8");

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "class-teacher-test-"));
    stage = path.join(base, "stage");
    dest = path.join(base, "dest");
    write(stage, "lab/README.md", "# Lab\n");
    write(stage, "lab/starter/app.ts", "const a = 1;\n");
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it("places everything in an empty destination, empty folders too", () => {
    fs.mkdirSync(path.join(stage, "lab", "output"));
    assert.deepEqual(findChanged(stage, dest), []);
    assert.equal(fs.existsSync(dest), false, "comparing writes nothing");
    placeFiles(stage, dest);
    assert.equal(read("lab/starter/app.ts"), "const a = 1;\n");
    assert.ok(fs.statSync(path.join(dest, "lab", "output")).isDirectory());
    assert.deepEqual(findChanged(stage, dest), []);
  });

  it("names edited files, also when the size stays the same", () => {
    write(dest, "lab/README.md", "# Lab\nmy note\n");
    write(dest, "lab/starter/app.ts", "const a = 2;\n");
    assert.deepEqual(findChanged(stage, dest).sort(), ["lab/README.md", "lab/starter/app.ts"]);
  });

  it("replaces only the named files and leaves the learner's other files alone", () => {
    write(dest, "lab/README.md", "my note\n");
    write(dest, "lab/starter/app.ts", "mine\n");
    write(dest, "lab/starter/extra.ts", "extra\n");
    placeFiles(stage, dest, ["lab/README.md"]);
    assert.equal(read("lab/README.md"), "# Lab\n");
    assert.equal(read("lab/starter/app.ts"), "mine\n");
    assert.equal(read("lab/starter/extra.ts"), "extra\n");
  });

  it("refuses when a folder and a file are in each other's place", () => {
    fs.mkdirSync(path.join(dest, "lab", "README.md"), { recursive: true });
    assert.throws(() => findChanged(stage, dest), /There is a folder at .*README\.md/);
    fs.rmSync(dest, { recursive: true });
    write(dest, "lab/starter", "a file\n");
    assert.throws(() => findChanged(stage, dest), /There is a file at .*starter\./);
  });

  it("places the missing files next to an edited one when nothing is named", () => {
    write(dest, "lab/README.md", "my note\n");
    assert.deepEqual(findChanged(stage, dest), ["lab/README.md"]);
    assert.equal(fs.existsSync(path.join(dest, "lab", "starter")), false, "comparing writes nothing");
    placeFiles(stage, dest);
    assert.equal(read("lab/README.md"), "my note\n");
    assert.equal(read("lab/starter/app.ts"), "const a = 1;\n");
  });

  it("does not write an identical file again", () => {
    write(dest, "lab/README.md", "# Lab\n");
    const old = new Date("2020-01-01T00:00:00Z");
    fs.utimesSync(path.join(dest, "lab", "README.md"), old, old);
    const changed = findChanged(stage, dest);
    assert.deepEqual(changed, []);
    placeFiles(stage, dest, changed);
    assert.equal(fs.statSync(path.join(dest, "lab", "README.md")).mtime.getTime(), old.getTime());
  });

  it("writes an empty .gitkeep into each downloaded folder that holds nothing but one folder", () => {
    write(stage, "course/module/demos/demo/main.cs", "// demo\n");
    write(dest, "course/module/demos/mine.md", "mine\n");
    placeFiles(stage, dest);
    assert.equal(read("course/.gitkeep"), "");
    assert.equal(read("course/module/.gitkeep"), "");
    for (const rel of [".", "course/module/demos", "course/module/demos/demo", "lab", "lab/starter"]) {
      assert.equal(fs.existsSync(path.join(dest, rel, ".gitkeep")), false, rel);
    }
    assert.deepEqual(findChanged(stage, dest), []);
  });
});
