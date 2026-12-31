import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { parseInvitationLink } from "../../src/invitationLink";

describe("parseInvitationLink", () => {
  it("takes the server from the address of the app", () => {
    const code = "K7Q4-M2XD-9HTV";
    assert.deepEqual(parseInvitationLink(` https://class-builder.app/einladung#${code}\n`), { serverUrl: "https://class-builder-mcp.integrations.at", code });
    assert.deepEqual(parseInvitationLink(`https://next.class-builder.app/einladung/#${code}`), { serverUrl: "https://next.class-builder-mcp.integrations.at", code });
  });

  it("refuses every other address", () => {
    for (const link of [
      "",
      "K7Q4-M2XD-9HTV",
      "https://class-builder.app.example.com/einladung#K7Q4",
      "https://class-builder.app@example.com/einladung#K7Q4",
      "http://class-builder.app/einladung#K7Q4",
      "https://class-builder.app/einladung",
      "https://class-builder.app/classes#K7Q4",
    ])
      assert.throws(() => parseInvitationLink(link), Error, link);
    assert.throws(() => parseInvitationLink("https://class-builder.app/open#K7Q4"), /group link/);
  });
});
