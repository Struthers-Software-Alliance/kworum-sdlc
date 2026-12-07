/**
 * The daily digest (ADR-015): with policy.digest set, each person in a role gets the items waiting
 * in the queues their roles work (nobody's, or theirs) and the open items they own that passed a
 * nudge limit; it renders as markdown, a Slack message and a Teams card. Team: alice
 * (product-owner, engineer), bob (engineer), carol (tester).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcService,
  digestPayload,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  renderDigest,
  type Digest,
  type DigestPolicy,
  type RepoConfig,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const roles = { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] };
const config = (policy: Record<string, unknown>) =>
  parseRepoConfig({ tracker: { backend: "memory" }, repo: { backend: "memory" }, roles, policy });

const DAY = 86_400_000;
let t = 0;
let mem: MemoryProvider;

beforeEach(() => {
  t = Date.parse("2026-12-01T09:00:00Z");
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => new Date((t += 1000)).toISOString() });
});

function as(login: string, cfg: RepoConfig = config({ digest: { chat: "slack" } })): SdlcService {
  mem.setCurrentUser({ login });
  return new SdlcService({
    tracker: mem,
    repo: mem,
    gates: new GateEngine(loadGatesConfig()),
    roles: new RoleDirectory(cfg.roles, mem),
    documents: loadDocumentSchemas(),
    repoConfig: cfg,
    now: () => t,
  });
}

async function ready(title: string): Promise<WorkItemRef> {
  const { ref } = await as("alice").create({
    type: "feature",
    title,
    summary: `${title}.`,
    acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then the respondent sees it.` }],
  });
  await as("alice").transition(ref, "mark-ready");
  return ref;
}

describe("the daily digest", () => {
  it("is off unless policy.digest is set", async () => {
    await ready("Reminders");
    expect(await as("ci", config({})).digest()).toEqual({ enabled: false, digest: null });
  });

  it("gives each person the queues their roles work and the stale work they own, and leaves out people with neither", async () => {
    const waiting = await ready("Reminders");
    const started = await ready("Exports");
    await as("bob").transition(started, "accept");
    t += 11 * DAY; // started: 11 days in development (default limit 10)

    const r = await as("ci").digest();
    if (!r.enabled) throw new Error("expected the digest");
    expect(r.digest.date).toBe("2026-12-12");
    const byLogin = Object.fromEntries(r.digest.people.map((p) => [p.login, p]));
    expect(Object.keys(byLogin)).toEqual(["alice", "bob"]); // carol: nothing in testing

    expect(byLogin.alice!.roles).toEqual(["product-owner", "engineer"]);
    expect(byLogin.alice!.queues.map((q) => [q.transition, q.items.map((i) => i.ref)])).toEqual([["accept", [waiting.display]]]);
    expect(byLogin.alice!.stale).toEqual([]);

    // bob: the same unowned queue, and his own item, stale by the nudge defaults (nudges are off)
    expect(byLogin.bob!.queues.map((q) => q.transition)).toEqual(["accept"]);
    expect(byLogin.bob!.owned).toBe(1);
    expect(byLogin.bob!.stale.map((s) => [s.ref, s.reasons])).toEqual([
      [started.display, [{ kind: "waiting", what: "development", days: 11, limit: 10 }]],
    ]);
  });

  it("uses the team's nudge limits when reminders are on", async () => {
    const started = await ready("Exports");
    await as("bob").transition(started, "accept");
    t += 3 * DAY;
    const strict = config({ digest: { chat: "slack" }, nudges: { after: { development: 2 } } });
    const r = await as("ci", strict).digest();
    if (!r.enabled) throw new Error("expected the digest");
    expect(r.digest.people.find((p) => p.login === "bob")!.stale.map((s) => s.reasons[0]!.limit)).toEqual([2]);
  });

  it("is empty when nothing waits", async () => {
    const r = await as("ci").digest();
    expect(r.enabled && r.digest.people).toEqual([]);
    if (r.enabled) expect(renderDigest(r.digest)).toContain("Nothing waits for anyone.");
  });
});

describe("rendering the digest", () => {
  const digest: Digest = {
    date: "2026-12-07",
    people: [
      {
        login: "alice",
        roles: ["product-owner", "engineer"],
        queues: [
          {
            transition: "accept",
            label: "Ready to accept",
            items: [1, 2, 3].map((n) => ({ ref: `#${n}`, title: `Item <${n}> & co`, state: "ready" as const, url: `https://tracker.example/${n}` })),
          },
        ],
        stale: [{ ref: "#9", title: "Exports", state: "review", reasons: [{ kind: "waiting", what: "review", days: 4, limit: 3 }] }],
        owned: 2,
      },
    ],
  };
  const policy = (p: Partial<DigestPolicy>): DigestPolicy => ({ chat: "slack", mentions: {}, limit: 5, ...p });

  it("as markdown, with links, the reasons, and a count past the limit", () => {
    expect(renderDigest(digest, { limit: 2 })).toBe(
      [
        "## SDLC digest for 2026-12-07",
        "",
        "### @alice (product-owner, engineer)",
        "",
        "- Ready to accept: 3 items",
        "  - [#1](https://tracker.example/1) Item <1> & co (ready)",
        "  - [#2](https://tracker.example/2) Item <2> & co (ready)",
        "  - and 1 more",
        "- Yours that need attention: 1 of the 2 open items you own",
        "  - #9 Exports (review): 4 days in review (limit 3)",
      ].join("\n"),
    );
  });

  it("for Slack, escaping text and mentioning people mapped to a member", () => {
    const { text } = digestPayload(digest, policy({ mentions: { alice: "U0ALICE" } })) as { text: string };
    expect(text).toContain("<@U0ALICE> (product-owner, engineer)");
    expect(text).toContain("<https://tracker.example/1|#1> Item &lt;1&gt; &amp; co (ready)");
    const unmapped = (digestPayload(digest, policy({})) as { text: string }).text;
    expect(unmapped).toContain("*alice* (product-owner, engineer)");
  });

  it("for Teams, as an Adaptive Card with a mention entity per mapped person", () => {
    const card = digestPayload(digest, policy({ chat: "teams", mentions: { alice: "alice@example.com" } })) as {
      attachments: { contentType: string; content: { body: { text: string }[]; msteams: { entities?: unknown[] } } }[];
    };
    const content = card.attachments[0]!.content;
    expect(card.attachments[0]!.contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(content.body.map((b) => b.text)).toContain("<at>alice</at> (product-owner, engineer)");
    expect(content.msteams.entities).toEqual([{ type: "mention", text: "<at>alice</at>", mentioned: { id: "alice@example.com", name: "alice" } }]);
  });

  it("refuses an unknown chat in the config, naming the ones it knows", () => {
    expect(() => config({ digest: { chat: "irc" } })).toThrow(/policy\.digest\.chat/);
  });
});
