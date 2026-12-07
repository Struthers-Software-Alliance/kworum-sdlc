import { describe, expect, it } from "vitest";
import {
  applyLabelChange,
  closingRefs,
  eventsToHistory,
  issueToWorkItem,
  labelsToMeta,
  sdlcLabels,
} from "@kworum-sdlc/provider-github";
import { renderBody, type RefCodec, type WorkItemRef } from "@kworum-sdlc/core";

const ref = (n: number): WorkItemRef => ({ backend: "github", id: String(n), display: `#${n}` });
const refs: RefCodec = {
  format: (r) => r.display,
  parse: (t) => (/^#(\d+)$/.test(t.trim()) ? ref(Number(t.trim().slice(1))) : null),
};

describe("labels", () => {
  it("reads SDLC metadata and defaults what is missing", () => {
    expect(labelsToMeta(["bug", "state:ready", "type:bug", "blocked"])).toEqual({
      state: "ready",
      type: "bug",
      priority: "normal",
      flags: ["blocked"],
      problems: [],
    });
    expect(labelsToMeta([])).toMatchObject({ state: "intake", type: "feature", priority: "normal" });
  });

  it("reports conflicting exclusive labels", () => {
    expect(labelsToMeta(["state:ready", "state:development"]).problems).toEqual([
      "Several state labels: ready, development",
    ]);
  });

  it("records every state label when there is not exactly one, for the gate check", () => {
    expect(labelsToMeta(["state:ready", "state:development"]).recordedStates).toEqual(["ready", "development"]);
    expect(labelsToMeta(["bug"]).recordedStates).toEqual([]);
    expect(labelsToMeta(["state:ready"])).not.toHaveProperty("recordedStates");
    const item = issueToWorkItem({ number: 4, title: "t", labels: ["type:bug"] }, ref(4), refs);
    expect(item.recordedStates).toEqual([]);
    expect(issueToWorkItem({ number: 5, title: "t", labels: ["state:uat"] }, ref(5), refs)).not.toHaveProperty("recordedStates");
  });

  it("marks closed issues, and issues whose body the tools wrote, for triage", () => {
    expect(issueToWorkItem({ number: 6, title: "t", labels: [], state: "closed" }, ref(6), refs)).toMatchObject({ closed: true });
    const tooled = issueToWorkItem({ number: 7, title: "t", labels: [], body: renderBody({ summary: "s", acceptanceCriteria: [], definitionOfDone: [], references: [], links: [], notes: "" }, refs) }, ref(7), refs);
    expect(tooled).toMatchObject({ recordedStates: [], writtenByTools: true });
    const filed = issueToWorkItem({ number: 8, title: "t", labels: [], body: "### What happened?\n\nIt broke." }, ref(8), refs);
    expect(filed).not.toHaveProperty("writtenByTools");
    expect(filed).not.toHaveProperty("closed");
  });

  it("ignores unknown values in a family", () => {
    expect(labelsToMeta(["state:bogus", "type:epic"])).toMatchObject({ state: "intake", type: "feature" });
  });

  it("reads a severity label, and sets or removes it, keeping the rest", () => {
    expect(labelsToMeta(["type:bug", "severity:major"]).severity).toBe("major");
    expect(labelsToMeta(["type:bug"])).not.toHaveProperty("severity");
    expect(labelsToMeta(["severity:major", "severity:minor"]).problems).toEqual(["Several severity labels: major, minor"]);
    expect(applyLabelChange(["type:bug", "severity:minor", "ours"], { severity: "critical" })).toEqual(["type:bug", "ours", "severity:critical"]);
    expect(applyLabelChange(["type:bug", "severity:minor", "ours"], { severity: null })).toEqual(["type:bug", "ours"]);
  });

  it("replaces a label family, keeps unrelated labels, and adds or removes flags", () => {
    expect(
      applyLabelChange(["enhancement", "state:ready", "needs-clarification"], {
        state: "development",
        addFlags: ["blocked"],
        removeFlags: ["needs-clarification"],
      }),
    ).toEqual(["enhancement", "state:development", "blocked"]);
  });

  it("defines a label for every state, type, priority, severity and flag, with GitHub-valid names", () => {
    const labels = sdlcLabels();
    expect(labels).toHaveLength(9 + 5 + 4 + 3 + 4);
    for (const l of labels) {
      expect(l.name.length).toBeLessThanOrEqual(50);
      expect(l.description.length).toBeLessThanOrEqual(100);
      expect(l.color).toMatch(/^[0-9a-f]{6}$/);
    }
  });
});

describe("issues", () => {
  it("maps an issue to a work item, taking the first assignee as owner", () => {
    const body = renderBody(
      {
        summary: "S",
        acceptanceCriteria: [{ id: "AC-1", text: "Given…" }],
        definitionOfDone: [],
        references: ["REG-13"],
        links: [{ kind: "parent", ref: ref(10) }],
        notes: "",
      },
      refs,
    );
    const item = issueToWorkItem(
      {
        number: 42,
        title: "T",
        body,
        html_url: "https://github.com/o/r/issues/42",
        labels: [{ name: "state:testing" }, "type:feature", { name: "priority:high" }],
        assignees: [{ login: "carol", name: "Carol" }, { login: "bob" }],
      },
      ref(42),
      refs,
    );
    expect(item).toMatchObject({
      ref: ref(42),
      state: "testing",
      priority: "high",
      owner: { login: "carol", name: "Carol" },
      acceptanceCriteria: [{ id: "AC-1", text: "Given…" }],
      links: [{ kind: "parent", ref: ref(10) }],
      references: ["REG-13"],
    });
  });
});

describe("history", () => {
  it("derives state, flag and owner events from issue events, in time order", () => {
    const h = eventsToHistory(
      ref(1),
      [
        { event: "labeled", label: { name: "state:ready" }, actor: { login: "alice" }, created_at: "2026-01-02T00:00:00Z" },
        { event: "labeled", label: { name: "state:intake" }, actor: { login: "alice" }, created_at: "2026-01-01T00:00:00Z" },
        // setLabels emits an unlabeled for the old state; it must not create a state event
        { event: "unlabeled", label: { name: "state:intake" }, actor: { login: "alice" }, created_at: "2026-01-02T00:00:00Z" },
        { event: "labeled", label: { name: "blocked" }, actor: { login: "bob" }, created_at: "2026-01-03T00:00:00Z" },
        { event: "assigned", assignee: { login: "bob" }, actor: { login: "bob" }, created_at: "2026-01-04T00:00:00Z" },
        { event: "unassigned", assignee: { login: "bob" }, actor: { login: "bob" }, created_at: "2026-01-05T00:00:00Z" },
        { event: "labeled", label: { name: "enhancement" }, actor: { login: "x" }, created_at: "2026-01-06T00:00:00Z" },
      ],
      { at: "2026-01-01T00:00:00Z", by: { login: "alice" } },
    );
    expect(h.map((e) => e.kind)).toEqual(["created", "state-changed", "state-changed", "flag-changed", "owner-changed", "owner-changed"]);
    expect(h[1]).toMatchObject({ from: null, to: "intake" });
    expect(h[2]).toMatchObject({ from: "intake", to: "ready", actor: { login: "alice" } });
    expect(h[5]).toMatchObject({ owner: null });
  });

  it("marks an app or the workflow token as an automation account", () => {
    const h = eventsToHistory(ref(1), [
      { event: "labeled", label: { name: "state:ready" }, actor: { login: "github-actions[bot]", type: "Bot" } as { login: string }, created_at: "2026-01-02T00:00:00Z" },
      { event: "labeled", label: { name: "state:development" }, actor: { login: "bob", type: "User" } as { login: string }, created_at: "2026-01-03T00:00:00Z" },
    ]);
    expect(h.map((e) => (e.kind === "state-changed" ? e.actor : null))).toEqual([{ login: "github-actions[bot]", bot: true }, { login: "bob" }]);
  });
});

describe("closing references", () => {
  it("finds same-repo closing keywords only", () => {
    const body = "Closes #12\nfixes: #13\nResolved o/r#14\nfixes other/repo#15\nrefs #16";
    expect(closingRefs(body, "o", "r")).toEqual([12, 13, 14]);
  });
});
