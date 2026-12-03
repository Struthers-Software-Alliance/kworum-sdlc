import { describe, expect, it } from "vitest";
import { BODY_MARKER, parseBody, renderBody, type BodyFields, type RefCodec } from "@kworum-sdlc/core";

const refs: RefCodec = {
  format: (r) => r.display,
  parse: (t) => {
    const m = /^#(\d+)$/.exec(t.trim());
    return m ? { backend: "github", id: m[1]!, display: `#${m[1]}` } : null;
  },
};

const full: BodyFields = {
  summary: "Send a reminder\nbefore progress expires.",
  acceptanceCriteria: [
    { id: "AC-1", text: "Given unfinished progress, when 24h remain, then a reminder is sent." },
    { id: "AC-2", text: "Given a finished form, when 24h remain, then no reminder is sent." },
  ],
  definitionOfDone: [
    { text: "Docs updated", done: true },
    { text: "Migration added", done: false },
  ],
  references: ["REG-13", "docs/Architecture.md#sessions"],
  links: [
    { kind: "parent", ref: { backend: "github", id: "10", display: "#10" } },
    { kind: "blocked-by", ref: { backend: "github", id: "11", display: "#11" } },
  ],
  notes: "Some notes.",
};

describe("body codec", () => {
  it("round-trips every field", () => {
    const body = renderBody(full, refs);
    expect(body.startsWith(BODY_MARKER)).toBe(true);
    expect(parseBody(body, refs)).toEqual(full);
  });

  it("omits empty optional sections", () => {
    const body = renderBody({ ...full, acceptanceCriteria: [], definitionOfDone: [], references: [], links: [], notes: "" }, refs);
    expect(body).not.toMatch(/Acceptance criteria|Definition of done|References|Links|Notes/);
    expect(parseBody(body, refs).summary).toBe(full.summary);
  });

  it("treats a body not written by the SDLC as the summary", () => {
    expect(parseBody("Just some text\r\nfrom a person.", refs)).toMatchObject({
      summary: "Just some text\nfrom a person.",
      acceptanceCriteria: [],
    });
    expect(parseBody(null, refs).summary).toBe("");
  });

  it("numbers criteria written without ids, continuing after the highest id", () => {
    const body = "## Acceptance criteria\n\n- **AC-3:** Given X, then Y\n- Given P,\n  when Q,\n  then R\n";
    expect(parseBody(body, refs).acceptanceCriteria).toEqual([
      { id: "AC-3", text: "Given X, then Y" },
      { id: "AC-4", text: "Given P,\nwhen Q,\nthen R" },
    ]);
  });

  it("keeps ticked Definition of Done boxes", () => {
    const body = "## Definition of done\n\n- [x] done one\n- [ ] open one\n- plain\n";
    expect(parseBody(body, refs).definitionOfDone).toEqual([
      { text: "done one", done: true },
      { text: "open one", done: false },
      { text: "plain", done: false },
    ]);
  });

  it("preserves unknown sections in notes and ignores headings inside code fences", () => {
    const body = "## Summary\n\nS\n\n## Design\n\n```md\n## Not a heading\n```\n\n## Notes\n\nN\n";
    const parsed = parseBody(body, refs);
    expect(parsed.summary).toBe("S");
    expect(parsed.notes).toBe("N\n\n## Design\n\n```md\n## Not a heading\n```");
    // and survives another round trip unchanged
    expect(parseBody(renderBody(parsed, refs), refs)).toEqual(parsed);
  });

  it("drops links it cannot parse or whose kind is unknown", () => {
    const parsed = parseBody("## Links\n\n- blocked-by: #4\n- duplicates: #5\n- blocks: nonsense\n", refs);
    expect(parsed.links).toEqual([{ kind: "blocked-by", ref: { backend: "github", id: "4", display: "#4" } }]);
  });
});
