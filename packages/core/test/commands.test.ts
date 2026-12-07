/**
 * Comment commands (ADR-011): "/kw <what>" on a work item, run by an automation account as the
 * person who wrote it, through the same gates. Team: alice (product-owner, engineer), bob
 * (engineer), carol (tester); the automation account is ci[bot].
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcService,
  attributeHistory,
  expectedFlags,
  lastActorInto,
  loadDocumentSchemas,
  loadGatesConfig,
  parseCommand,
  parseRepoConfig,
  type Person,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const roles = { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] };
const config = parseRepoConfig({ tracker: { backend: "memory" }, repo: { backend: "memory" }, roles, policy: { selfApproval: { accept: "block" } } });
const BOT: Person = { login: "ci[bot]", bot: true };

let t = 0;
let mem: MemoryProvider;

beforeEach(() => {
  t = Date.parse("2026-12-01T09:00:00Z");
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => new Date((t += 1000)).toISOString() });
});

function service(actingAs?: string): SdlcService {
  return new SdlcService({
    tracker: mem,
    repo: mem,
    gates: new GateEngine(loadGatesConfig(), config.policy.selfApproval),
    roles: new RoleDirectory(config.roles, mem),
    documents: loadDocumentSchemas(),
    repoConfig: config,
    now: () => t,
    ...(actingAs ? { actingAs: { login: actingAs } } : {}),
  });
}

/** The person signed in to Claude Code or the CLI. */
function as(login: string): SdlcService {
  mem.setCurrentUser({ login });
  return service();
}

/** A comment command: the automation account runs it for its author. */
async function say(login: string, ref: WorkItemRef, body: string) {
  mem.setCurrentUser(BOT);
  return service(login).command(ref, body);
}

async function intake(title = "Reminders"): Promise<WorkItemRef> {
  const { ref } = await as("alice").create({
    type: "feature",
    title,
    summary: `${title}.`,
    acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()} are due, then the respondent gets one.` }],
  });
  return ref;
}

const last = (ref: WorkItemRef) => mem.commentsOf(ref).at(-1)!.body;

describe("parseCommand", () => {
  it("reads the first line's verb, and the rest as its text", () => {
    expect(parseCommand("/kw accept 2026-12-20 looks good\nsecond line")).toEqual({ verb: "accept", rest: "2026-12-20 looks good\nsecond line", line: "/kw accept 2026-12-20 looks good" });
    expect(parseCommand("\n  /KW Help  ")).toMatchObject({ verb: "help", rest: "" });
    expect(parseCommand("/kw")).toMatchObject({ verb: "help" });
  });

  it("is not a command unless the comment starts with one", () => {
    expect(parseCommand("Thanks! /kw accept")).toBeNull();
    expect(parseCommand("/kworum accept")).toBeNull();
    expect(parseCommand("/kw:next shows the queue")).toBeNull();
    expect(parseCommand("")).toBeNull();
  });
});

describe("comment commands", () => {
  it("move an item on as the person who wrote them, credited to them, not the automation account", async () => {
    const ref = await intake();
    expect(await say("alice", ref, "/kw mark-ready")).toEqual({ status: "done", verb: "mark-ready" });
    expect(last(ref)).toMatch(/^\*\*SDLC\*\* `mark-ready`: `intake` → `ready` by @alice/);

    expect(await say("bob", ref, "/kw accept 2026-12-20\nStarting today.")).toEqual({ status: "done", verb: "accept" });
    const item = await mem.get(ref);
    expect([item.state, item.owner?.login]).toEqual(["development", "bob"]);
    expect(mem.commentsOf(ref).map((c) => c.body).join("\n")).toContain("2026-12-20");

    // the tracker recorded the automation account; the history credits the people
    const history = await service().history(ref);
    expect(lastActorInto(history, "ready")?.login).toBe("alice");
    expect(lastActorInto(history, "development")?.login).toBe("bob");
  });

  it("keep separation of duties: whoever readied an item cannot accept it, by comment either", async () => {
    const ref = await intake();
    await say("alice", ref, "/kw mark-ready");
    const r = await say("alice", ref, "/kw accept");
    expect(r.status).toBe("refused");
    expect((await mem.get(ref)).state).toBe("ready");
    expect(last(ref)).toMatch(/^\*\*SDLC\*\* `\/kw accept` from @alice was not done:\n\n- .*alice/);
    expect(last(ref)).toContain("`/kw help` lists what you can do with this item.");
  });

  it("hand a rejected item back to whoever readied it by comment, not to the automation account", async () => {
    const ref = await intake();
    await say("alice", ref, "/kw mark-ready");
    await say("bob", ref, "/kw reject AC-1: which reminders?");
    const item = await mem.get(ref);
    expect([item.state, item.owner?.login, item.flags]).toEqual(["intake", "alice", ["needs-clarification"]]);
  });

  it("answer a refusal with the gate's reasons", async () => {
    const ref = await intake();
    expect((await say("carol", ref, "/kw mark-ready")).status).toBe("refused");
    expect(last(ref)).toMatch(/^\*\*SDLC\*\* `\/kw mark-ready` from @carol was not done:\n\n- /);
    expect(last(ref)).toMatch(/product-owner/);
  });

  it("answer /kw help with what that person can do, and how to write it", async () => {
    const ref = await intake();
    await say("alice", ref, "/kw mark-ready");
    expect((await say("bob", ref, "/kw help")).status).toBe("help");
    const help = last(ref);
    expect(help).toMatch(/^\*\*SDLC\*\* @bob: what you can do with .* \(`ready`, owner: unassigned\)\./);
    expect(help).toContain("- `/kw accept [YYYY-MM-DD] [comment]`: `ready` → `development`");
    expect(help).toContain("- `/kw reject <why>`: `ready` → `intake`");
    expect(help).toMatch(/Not open to you now:\n- `request-design`: /);
    expect(help).not.toContain("`merge`"); // automation's, never a person's
    expect(help).toContain("`/kw block <why>`");
  });

  it("answer a command that does not exist", async () => {
    const ref = await intake();
    expect(await say("bob", ref, "/kw approve")).toEqual({ status: "unknown", verb: "approve" });
    expect(last(ref)).toMatch(/^\*\*SDLC\*\* @bob: `\/kw approve` is not a command\./);
    expect(last(ref)).toContain("`mark-ready`");
  });

  it("assign, commit to a date, and ignore comments that are not commands", async () => {
    const ref = await intake();
    await say("alice", ref, "/kw mark-ready");
    await say("bob", ref, "/kw accept");
    expect(await say("bob", ref, "/kw commit 2026-12-24 first slot")).toEqual({ status: "done", verb: "commit" });
    expect(await say("bob", ref, "/kw assign @alice pairing on it")).toEqual({ status: "done", verb: "assign" });
    expect((await mem.get(ref)).owner?.login).toBe("alice");
    expect(await say("bob", ref, "/kw assign")).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/^Say who/)] });
    expect(await say("bob", ref, "Looks good to me")).toEqual({ status: "ignored" });
  });
});

describe("block and unblock", () => {
  it("block by hand with why, recorded so the gate check expects the flag", async () => {
    const ref = await intake();
    expect(await say("bob", ref, "/kw block")).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/^Say what blocks it/)] });
    expect(await say("bob", ref, "/kw block waiting for the mail provider's API key")).toEqual({ status: "done", verb: "block" });
    expect((await mem.get(ref)).flags).toEqual(["blocked"]);
    expect(last(ref)).toBe("**SDLC** `blocked` by @bob\n\n> waiting for the mail provider's API key");
    const gates = loadGatesConfig();
    expect([...expectedFlags({ type: "feature" }, mem.commentsOf(ref).map((c) => ({ ...c, author: c.author ?? null })), gates)]).toEqual(["blocked"]);
    expect(await say("bob", ref, "/kw unblock key arrived")).toEqual({ status: "done", verb: "unblock" });
    expect((await mem.get(ref)).flags).toEqual([]);
    expect(last(ref)).toBe("**SDLC** `blocked` cleared: by @bob\n\n> key arrived");
  });

  it("refuse to unblock an item an open defect still blocks", async () => {
    const ref = await intake();
    await say("alice", ref, "/kw mark-ready");
    await say("bob", ref, "/kw accept");
    const { ref: defect } = await as("carol").create({
      type: "defect",
      title: "Reminder sent twice",
      summary: "Seen in testing.",
      acceptanceCriteria: [{ id: "AC-1", text: "Given a reminder, when it is due, then it is sent once." }],
      links: [{ kind: "parent", ref }],
    });
    const r = await say("bob", ref, "/kw unblock");
    expect(r.reasons).toEqual([`${defect.display} still blocks ${ref.display}: it is unblocked once it reaches \`testing\`.`]);
    expect((await mem.get(ref)).flags).toContain("blocked");
  });
});

describe("attributeHistory", () => {
  const ref = { id: "1", display: "#1" } as WorkItemRef;
  const change = (actor: Person) => ({ kind: "state-changed" as const, ref, from: "intake" as const, to: "ready" as const, actor, at: "2026-12-01T09:00:00Z" });
  const audit = (author: Person, by: string, at = "2026-12-01T09:00:02Z") => ({ author, at, body: `**SDLC** \`mark-ready\`: \`intake\` → \`ready\` by @${by} · owner: unassigned` });

  it("credits an automation account's change to the person its own audit comment names", () => {
    expect(attributeHistory([change(BOT)], [audit(BOT, "alice")])[0]).toMatchObject({ actor: { login: "alice" } });
  });

  it("never re-credits a person's own change, or trusts an audit comment another account wrote", () => {
    expect(attributeHistory([change({ login: "alice" })], [audit({ login: "alice" }, "bob")])[0]).toMatchObject({ actor: { login: "alice" } });
    expect(attributeHistory([change(BOT)], [audit({ login: "mallory" }, "bob")])[0]).toMatchObject({ actor: BOT });
    expect(attributeHistory([change(BOT)], [audit(BOT, "alice", "2026-12-01T10:00:00Z")])[0]).toMatchObject({ actor: BOT }); // an hour later: not this change's
  });
});
