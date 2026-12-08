/**
 * Provider conformance suite. Every TrackerProvider must pass it: the in-memory provider in
 * every test run, GitHub (and later Azure DevOps) against a sandbox when credentials are set.
 * Keeping all providers on one suite is what keeps the abstraction honest.
 */
import { describe, expect, it } from "vitest";
import type { Person, TrackerProvider, WorkItemRef } from "@kworum-sdlc/core";

export interface ConformanceSetup {
  tracker: TrackerProvider;
  /** A login that can be assigned work items (the sandbox's own user for real backends). */
  assignee: Person;
}

export interface ConformanceOptions {
  /** Slow backends need longer per-test timeouts. */
  timeout?: number;
  /** Prefix for created titles, so sandbox items are easy to find and clean up. */
  titlePrefix?: string;
  /**
   * query() is eventually consistent (TrackerProvider contract). Query assertions are retried
   * for up to this long. 0 (default) demands immediate consistency, as in-memory backends give.
   */
  consistencyWindowMs?: number;
}

/** Retry an assertion until it passes or the window closes. */
async function eventually(windowMs: number, assertion: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + windowMs;
  for (;;) {
    try {
      return await assertion();
    } catch (e) {
      if (Date.now() >= deadline) throw e;
      await new Promise((r) => setTimeout(r, Math.min(2_000, windowMs / 5)));
    }
  }
}

export function trackerConformance(
  name: string,
  setup: () => Promise<ConformanceSetup> | ConformanceSetup,
  opts: ConformanceOptions = {},
): void {
  const timeout = opts.timeout ?? 5_000;
  const window = opts.consistencyWindowMs ?? 0;
  const t = (title: string) => `${opts.titlePrefix ?? "[conformance]"} ${title}`;

  describe(`TrackerProvider conformance: ${name}`, () => {
    const make = async (env: ConformanceSetup, title: string, extra: Partial<Parameters<TrackerProvider["create"]>[0]> = {}) =>
      env.tracker.create(
        {
          type: "feature",
          title: t(title),
          summary: "Created by the conformance suite.",
          acceptanceCriteria: [{ id: "AC-1", text: "Given a thing, when it happens, then it works." }],
          ...extra,
        },
        { state: "intake", owner: null },
      );

    it("creates and reads back every field", { timeout }, async () => {
      const env = await setup();
      const ref = await env.tracker.create(
        {
          type: "bug",
          title: t("round trip"),
          summary: "A summary\nover two lines.",
          acceptanceCriteria: [
            { id: "AC-1", text: "Given A, when B, then C." },
            { id: "AC-2", text: "Given D, when E, then F." },
          ],
          definitionOfDone: [{ text: "Docs updated", done: false }],
          priority: "high",
          references: ["REG-13", "D148"],
          notes: "Free notes.",
        },
        { state: "ready", owner: env.assignee },
      );
      const item = await env.tracker.get(ref);
      expect(item.title).toBe(t("round trip"));
      expect(item.type).toBe("bug");
      expect(item.summary).toBe("A summary\nover two lines.");
      expect(item.acceptanceCriteria).toEqual([
        { id: "AC-1", text: "Given A, when B, then C." },
        { id: "AC-2", text: "Given D, when E, then F." },
      ]);
      expect(item.definitionOfDone).toEqual([{ text: "Docs updated", done: false }]);
      expect(item.priority).toBe("high");
      expect(item.references).toEqual(["REG-13", "D148"]);
      expect(item.notes).toBe("Free notes.");
      expect(item.state).toBe("ready");
      expect(item.flags).toEqual([]);
      expect(item.owner?.login.toLowerCase()).toBe(env.assignee.login.toLowerCase());
    });

    it("parses its own display references", { timeout }, async () => {
      const env = await setup();
      const ref = await make(env, "parse ref");
      expect(env.tracker.parseRef(ref.display)).toEqual(ref);
      expect(env.tracker.parseRef("not a ref")).toBeNull();
    });

    it("keeps exactly one state", { timeout }, async () => {
      const env = await setup();
      const ref = await make(env, "state");
      await env.tracker.setState(ref, "ready");
      await env.tracker.setState(ref, "development");
      expect((await env.tracker.get(ref)).state).toBe("development");
    });

    it("adds and removes flags", { timeout }, async () => {
      const env = await setup();
      const ref = await make(env, "flags");
      await env.tracker.setFlags(ref, ["needs-clarification", "blocked"], []);
      expect((await env.tracker.get(ref)).flags.sort()).toEqual(["blocked", "needs-clarification"]);
      await env.tracker.setFlags(ref, [], ["blocked"]);
      expect((await env.tracker.get(ref)).flags).toEqual(["needs-clarification"]);
    });

    it("assigns a single owner and unassigns", { timeout }, async () => {
      const env = await setup();
      const ref = await make(env, "owner");
      await env.tracker.assign(ref, env.assignee);
      expect((await env.tracker.get(ref)).owner?.login.toLowerCase()).toBe(env.assignee.login.toLowerCase());
      await env.tracker.assign(ref, null);
      expect((await env.tracker.get(ref)).owner).toBeNull();
    });

    it("updates only the fields in a patch", { timeout }, async () => {
      const env = await setup();
      const ref = await make(env, "patch", { references: ["REG-1"] });
      await env.tracker.update(ref, { summary: "Changed." });
      const item = await env.tracker.get(ref);
      expect(item.summary).toBe("Changed.");
      expect(item.references).toEqual(["REG-1"]);
      expect(item.acceptanceCriteria).toHaveLength(1);
      // a feature becomes a bug (SdlcService.retype), in the same state
      await env.tracker.update(ref, { type: "bug" });
      expect(await env.tracker.get(ref)).toMatchObject({ type: "bug", state: item.state, summary: "Changed." });
    });

    it("keeps a bug's severity, changes it, and clears it", { timeout }, async () => {
      const env = await setup();
      const ref = await make(env, "severity", { type: "bug", severity: "major" });
      expect((await env.tracker.get(ref)).severity).toBe("major");
      await env.tracker.update(ref, { severity: "critical" });
      expect(await env.tracker.get(ref)).toMatchObject({ severity: "critical", priority: "normal" });
      await env.tracker.update(ref, { severity: null });
      expect(await env.tracker.get(ref)).not.toHaveProperty("severity");
      // an item without one has none
      expect(await env.tracker.get(await make(env, "no-severity", { type: "bug" }))).not.toHaveProperty("severity");
    });

    it("links blocked-by and regression-of with their inverses, and parents", { timeout }, async () => {
      const env = await setup();
      const parent = await make(env, "parent", { type: "initiative", acceptanceCriteria: [] });
      const a = await make(env, "a");
      const b = await make(env, "b");
      const bug = await make(env, "regression", { type: "bug" });
      await env.tracker.link(a, "blocked-by", b);
      await env.tracker.link(a, "parent", parent);
      await env.tracker.link(bug, "regression-of", b);
      const ia = await env.tracker.get(a);
      const ib = await env.tracker.get(b);
      expect(ia.links).toContainEqual({ kind: "blocked-by", ref: b });
      expect(ia.links).toContainEqual({ kind: "parent", ref: parent });
      expect(ib.links).toContainEqual({ kind: "blocks", ref: a });
      expect(ib.links).toContainEqual({ kind: "regressed-by", ref: bug });
      expect((await env.tracker.get(bug)).links).toContainEqual({ kind: "regression-of", ref: b });
      await eventually(window, async () => {
        const children = await env.tracker.query({ parent });
        expect(children.map((c) => c.ref.id)).toContain(a.id);
      });
    });

    it("queries by state, type, flags and owner", { timeout }, async () => {
      const env = await setup();
      const x = await make(env, "query x");
      await env.tracker.setState(x, "testing");
      await env.tracker.setFlags(x, ["blocked"], []);
      await env.tracker.assign(x, env.assignee);
      await eventually(window, async () => {
        const found = await env.tracker.query({ states: ["testing"], types: ["feature"], flags: ["blocked"], owner: env.assignee.login });
        expect(found.map((i) => i.ref.id)).toContain(x.id);
        const notFound = await env.tracker.query({ states: ["testing"], owner: null });
        expect(notFound.map((i) => i.ref.id)).not.toContain(x.id);
      });
    });

    it("records state history with actors, oldest first", { timeout }, async () => {
      const env = await setup();
      const ref = await make(env, "history");
      await env.tracker.setState(ref, "ready");
      await env.tracker.setState(ref, "development");
      const states = (await env.tracker.history(ref)).filter((e) => e.kind === "state-changed");
      expect(states.map((e) => (e.kind === "state-changed" ? [e.from, e.to] : null))).toEqual([
        [null, "intake"],
        ["intake", "ready"],
        ["ready", "development"],
      ]);
      const me = await env.tracker.currentUser();
      for (const e of states) expect(e.actor?.login.toLowerCase()).toBe(me.login.toLowerCase());
    });

    it("comments", { timeout }, async () => {
      const env = await setup();
      const ref: WorkItemRef = await make(env, "comment");
      await expect(env.tracker.comment(ref, "**SDLC** conformance comment")).resolves.toBeUndefined();
      await env.tracker.comment(ref, "second");
      const me = await env.tracker.currentUser();
      const all = await env.tracker.comments(ref);
      expect(all.map((c) => c.body)).toEqual(["**SDLC** conformance comment", "second"]);
      expect(all[1]!.author?.login.toLowerCase()).toBe(me.login.toLowerCase());
      expect((await env.tracker.comments(ref, { limit: 1 })).map((c) => c.body)).toEqual(["second"]);
    });
  });
}
