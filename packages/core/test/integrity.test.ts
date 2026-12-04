/**
 * Gate check (ADR-007): a state changed without the SDLC tools is reported or restored.
 * alice (product-owner, engineer), bob (engineer), carol (tester).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcService,
  expectedState,
  loadDocumentSchemas,
  loadGatesConfig,
  parseAudits,
  parseRepoConfig,
  type GateCheckMode,
  type WorkItemComment,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const roles = { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] };
const gates = loadGatesConfig();

let mem: MemoryProvider;
let tick = 0;

beforeEach(() => {
  tick = 0;
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => `2026-12-03T10:${String(Math.floor(tick / 60)).padStart(2, "0")}:${String(tick++ % 60).padStart(2, "0")}Z` });
});

function as(login: string, gateCheck: GateCheckMode = "report"): SdlcService {
  mem.setCurrentUser({ login });
  const config = parseRepoConfig({ tracker: { backend: "memory" }, roles, policy: { gateCheck } });
  return new SdlcService({
    tracker: mem,
    repo: mem,
    gates: new GateEngine(gates),
    roles: new RoleDirectory(config.roles, mem),
    documents: loadDocumentSchemas(),
    repoConfig: config,
  });
}

const later = () => Date.parse("2026-12-03T12:00:00Z");

async function readyFeature(): Promise<WorkItemRef> {
  const alice = as("alice");
  const { ref } = await alice.create({
    type: "feature",
    title: "Reminder before progress expires",
    summary: "Respondents get a reminder.",
    acceptanceCriteria: [{ id: "AC-1", text: "Given unfinished progress, when 24h remain, then a reminder is sent." }],
  });
  await alice.transition(ref, "mark-ready");
  return ref;
}

const comment = (body: string, login = "alice", at = "2026-12-03T10:00:00Z"): WorkItemComment => ({ author: { login }, body, at });

describe("audit trail", () => {
  it("reads the transitions the core recorded, and nothing else", () => {
    const audits = parseAudits([
      comment("**SDLC** `mark-ready`: `intake` → `ready` by @alice · owner: unassigned"),
      comment("**SDLC** `uat-pass`: `uat` by @alice · owner: unassigned\nFlags added: `uat-passed`"),
      comment("**SDLC** `blocked` by defect #7: Wrong total"),
      comment("**SDLC** `blocked` cleared: defect #7 reached `testing`, and no other defect of this item is open."),
      comment("**SDLC** owner → @bob by @alice"),
      comment("Looks good to me"),
    ]);
    expect(audits.map((a) => [a.transition, a.from, a.to])).toEqual([
      ["mark-ready", "intake", "ready"],
      ["uat-pass", "uat", "uat"],
    ]);
  });

  it("gives the state of the last move the gate rules can make", () => {
    const f = { type: "feature" as const };
    expect(expectedState(f, [], gates).state).toBe("intake");
    expect(expectedState({ type: "defect" }, [], gates).state).toBe("development");
    const trail = parseAudits([
      comment("**SDLC** `mark-ready`: `intake` → `ready` by @alice · owner: unassigned"),
      comment("**SDLC** `accept`: `ready` → `development` by @bob · owner: @bob"),
      // not a move accept makes: ignored
      comment("**SDLC** `accept`: `testing` → `released` by @bob · owner: @bob"),
      // the gate check only restores: ignored
      comment("**SDLC** `gate-check`: `review` → `released` by automation"),
    ]);
    expect(expectedState(f, trail, gates)).toMatchObject({ state: "development", basis: { transition: "accept" } });
    // a transition the rules no longer define still counts
    const renamed = parseAudits([comment("**SDLC** `old-name`: `intake` → `ready` by @alice · owner: unassigned")]);
    expect(expectedState(f, renamed, gates).state).toBe("ready");
  });
});

describe("gate check", () => {
  it("passes items moved only with the SDLC tools", async () => {
    const ref = await readyFeature();
    await as("bob").transition(ref, "accept");
    expect(await as("bob").gateCheck(ref, { now: later })).toMatchObject({ status: "ok", expected: "development" });
  });

  it("reports a state changed by hand, once, saying what to do", async () => {
    const ref = await readyFeature();
    as("bob");
    await mem.setState(ref, "development"); // bob skips accept

    const result = await as("bob").gateCheck(ref, { now: later });
    expect(result).toMatchObject({ status: "reported", recorded: ["development"], expected: "ready", changedBy: "bob" });
    expect(result.message).toContain("it was moved to `development` by @bob without the SDLC tools");
    expect(result.message).toContain("`mark-ready` by @alice");
    expect(result.message).toContain("`accept`");
    expect((await mem.get(ref)).state).toBe("development");
    expect(mem.commentsOf(ref).at(-1)?.body).toMatch(/^\*\*SDLC\*\* gate check: /);

    expect((await as("bob").gateCheck(ref, { now: later })).status).toBe("already-reported");
    expect(mem.commentsOf(ref).filter((c) => c.body.startsWith("**SDLC** gate check")).length).toBe(1);
  });

  it("restores the recorded state when the policy is revert, and is quiet afterwards", async () => {
    const ref = await readyFeature();
    as("bob");
    await mem.setState(ref, "development");

    const result = await as("github-actions[bot]", "revert").gateCheck(ref, { now: later });
    expect(result).toMatchObject({ status: "reverted", expected: "ready" });
    expect((await mem.get(ref)).state).toBe("ready");
    expect(mem.commentsOf(ref).at(-1)?.body).toMatch(/^\*\*SDLC\*\* `gate-check`: `development` → `ready` by automation/);

    expect((await as("github-actions[bot]", "revert").gateCheck(ref, { now: later })).status).toBe("ok");
    // the proper route still works
    await as("bob").transition(ref, "accept");
    expect((await as("bob").gateCheck(ref, { now: later })).status).toBe("ok");
  });

  it("waits out a change too recent to judge: the tools write the audit comment just after the state", async () => {
    const ref = await readyFeature();
    as("bob");
    await mem.setState(ref, "development");
    const changed = Date.parse((await mem.get(ref)).updatedAt!);
    const justNow = () => changed + 5_000;
    const svc = as("bob");
    expect((await svc.gateCheck(ref, { now: justNow, graceMs: 60_000 })).status).toBe("pending");

    const waited: number[] = [];
    const result = await svc.gateCheck(ref, { now: justNow, graceMs: 60_000, wait: async (ms) => void waited.push(ms) });
    expect(waited).toEqual([55_000]);
    expect(result.status).toBe("reported");
  });

  it("does nothing when the policy is off, and the mode can be overridden", async () => {
    const ref = await readyFeature();
    as("bob");
    await mem.setState(ref, "review");
    expect((await as("bob", "off").gateCheck(ref, { now: later })).status).toBe("off");
    expect((await as("bob", "off").gateCheck(ref, { now: later, mode: "revert" })).status).toBe("reverted");
    expect((await mem.get(ref)).state).toBe("ready");
  });

  it("sweeps every item", async () => {
    const a = await readyFeature();
    const b = await readyFeature();
    as("carol");
    await mem.setState(b, "uat");
    const results = await as("carol").gateCheckAll({ now: later });
    expect(results.map((r) => [r.ref.id, r.status])).toEqual([
      [a.id, "ok"],
      [b.id, "reported"],
    ]);
  });
});
