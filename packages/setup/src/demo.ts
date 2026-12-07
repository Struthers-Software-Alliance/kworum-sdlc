/**
 * kw demo: a folder to try the whole lifecycle in, with no hosted repository. The work items live
 * in the memory backend (.kworum/memory.json); the folder's working tree stands in for the
 * default branch. It is seeded with six weeks of a small team's real history, made through the
 * same service and gates a team uses, so every queue, the dashboard and the forecast have
 * something to show. `kw demo merge` stands in for the hosting service merging a pull request.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { SdlcError, branchName, type Priority, type PullRequestRef, type State, type SyncResult, type WorkItemRef } from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";
import { createRuntime, type Runtime } from "@kworum-sdlc/runtime";
import { Git } from "./git.js";

const DAY = 86_400_000;

/** Who you are in the demo: a member of every role, so every queue is yours to try. */
export const DEMO_USER = "you";

export const DEMO_CONFIG = `# Kworum demo. The memory backend keeps the work items in .kworum/memory.json, on this
# computer: nothing here reaches a hosted repository. Every setting: docs/configuration.md.
version: 1
project:
  name: Online shop (demo)
tracker:
  backend: memory
  memory:
    user: ${DEMO_USER}            # who you act as; KWORUM_USER overrides it (KWORUM_USER=bob kw next)
roles:
  product-owner: [alice, ${DEMO_USER}]
  architect: [alice, ${DEMO_USER}]
  engineer: [bob, ${DEMO_USER}]
  tester: [carol, ${DEMO_USER}]
policy:
  nudges: {}           # remind people of stale work: kw nudge --dry-run
  wip:
    states:
      development: 2   # accept a third item and the dashboard shows the limit broken
release:
  trigger: manual      # kw release <version> releases what passed UAT
`;

interface Spec {
  title: string;
  type?: "feature" | "bug" | "defect";
  priority?: Priority;
  summary: string;
  criteria: string[];
}

/** Released work. `defect`: its first test run failed, and a defect was filed and fixed. `late`: done after the date committed to. */
const RELEASES: { version: string; daysAgo: number; items: (Spec & { defect?: { spec: Spec; observed: string }; late?: boolean })[] }[] = [
  {
    version: "1.0.0",
    daysAgo: 29,
    items: [
      {
        title: "Basket page",
        summary: "Shoppers see what they are about to buy.",
        criteria: [
          "Given items in the basket, when the shopper opens it, then each item shows its name, quantity and price.",
          "Given an empty basket, when the shopper opens it, then it says the basket is empty and links back to the shop.",
        ],
      },
      {
        title: "Prices in the basket",
        summary: "The basket shows each line's price and the total.",
        criteria: ["Given two items in the basket, when the shopper opens it, then it shows each line's price and their sum as the total."],
      },
    ],
  },
  {
    version: "1.1.0",
    daysAgo: 22,
    items: [
      {
        title: "Card payments",
        summary: "Shoppers pay by card.",
        criteria: [
          "Given a valid card, when the shopper pays, then the order is placed and the confirmation page shows its number.",
          "Given a declined card, when the shopper pays, then no order is placed and the shopper is asked for another card.",
        ],
        defect: {
          observed: "The order was placed although the card was declined.",
          spec: {
            title: "A declined card still places the order",
            type: "defect",
            summary: "Found testing Card payments: a declined payment leaves a placed order behind.",
            criteria: ["Given a declined card, when the shopper pays, then no order is placed."],
          },
        },
      },
      {
        title: "The basket total ignores the quantity",
        type: "bug",
        priority: "high",
        summary: "With two of an item in the basket, the total counts it once.",
        criteria: ["Given 2 of an item priced 5.00 in the basket, when the shopper opens it, then the total is 10.00."],
      },
    ],
  },
  {
    version: "1.2.0",
    daysAgo: 15,
    items: [
      {
        title: "Delivery address form",
        summary: "Shoppers give the address to deliver to.",
        criteria: ["Given the checkout, when the shopper enters a delivery address without a postcode, then they cannot continue and the form says what is missing."],
      },
      {
        title: "Payment errors explained to the shopper",
        summary: "A refused payment says why, in plain words.",
        criteria: ["Given a payment the bank refuses, when the shopper pays, then the page says why in plain words and the basket is kept."],
        late: true,
      },
    ],
  },
  {
    version: "1.3.0",
    daysAgo: 8,
    items: [
      {
        title: "Order summary page",
        summary: "After paying, the shopper sees what they ordered.",
        criteria: [
          "Given a placed order, when the confirmation page opens, then it lists the items and the total paid.",
          "Given a placed order, when the confirmation page opens, then it shows the delivery address.",
        ],
        defect: {
          observed: "No delivery address on the page.",
          spec: {
            title: "The confirmation page leaves out the delivery address",
            type: "defect",
            summary: "Found testing Order summary page: the address the order goes to is not shown.",
            criteria: ["Given a placed order, when the confirmation page opens, then it shows the delivery address."],
          },
        },
      },
      {
        title: "Tax shown on each line",
        summary: "Each basket line shows the tax its price includes.",
        criteria: ["Given a taxed item in the basket, when the shopper opens it, then its line shows the tax included in its price."],
      },
    ],
  },
  {
    version: "1.4.0",
    daysAgo: 1,
    items: [
      {
        title: "Remember the shopper's email",
        summary: "A returning shopper does not type their email again.",
        criteria: ["Given a shopper who checked out before on this device, when they reach the checkout, then their email is filled in."],
      },
    ],
  },
];

const OPEN = {
  guest: {
    title: "Guest checkout",
    summary: "Shoppers buy without creating an account.",
    criteria: [
      "Given a shopper who is not signed in, when they check out, then they can pay giving an email address only.",
      "Given a guest order, when it is placed, then its confirmation is sent to the email address given.",
    ],
  },
  shipping: {
    title: "Shipping options",
    summary: "Shoppers choose how fast their order arrives.",
    criteria: ["Given a delivery address, when the shopper reaches delivery, then they choose standard or express, and the total includes the price of the one chosen."],
  },
  history: {
    title: "Order history",
    summary: "Signed-in shoppers see their past orders.",
    criteria: ["Given a signed-in shopper, when they open their account, then their orders are listed newest first, each with its date, total and state."],
  },
  discounts: {
    title: "Discount codes",
    summary: "Shoppers apply a discount code at checkout.",
    criteria: [
      "Given a valid code, when the shopper applies it, then the total drops by its discount.",
      "Given an expired code, when the shopper applies it, then the basket says it has expired and the total is unchanged.",
    ],
  },
  lookup: {
    title: "Address lookup",
    summary: "Shoppers find their address from the postcode instead of typing it.",
    criteria: ["Given a postcode, when the shopper looks it up, then they pick their address from a list and the form is filled in."],
  },
  savedCards: {
    title: "Saved cards",
    summary: "Signed-in shoppers pay with a card they used before.",
    criteria: ["Given a signed-in shopper who paid by card before, when they check out, then they can pay with the saved card after entering its security code."],
  },
  email: {
    title: "Order confirmation email",
    priority: "high" as Priority,
    summary: "Shoppers get an email when their order is placed.",
    criteria: ["Given a placed order, when it is confirmed, then the shopper receives an email with the items, the total and the delivery address within a minute."],
  },
  giftCards: {
    title: "Gift cards",
    summary: "Shoppers pay part or all of an order with a gift card. To refine: paying part of an order, and what happens to the balance left on the card.",
    criteria: [],
  },
} satisfies Record<string, Spec>;

const ROUNDING_BUG: Spec = {
  title: "The total rounds wrongly for currencies with three decimals",
  type: "bug",
  priority: "high",
  summary: "Prices in a currency with three decimal places are rounded to two in the basket total.",
  criteria: ["Given an item priced 1.005 in a three-decimal currency, when the shopper opens the basket, then the total shows 1.005."],
};

const INITIATIVE_SUMMARY = `# Initiative Summary: Online checkout

## Overview
Let shoppers buy what is in their basket: pay, give an address, and get a confirmation.

## Glossary
- **Basket**: the items a shopper means to buy.
- **Order**: a paid basket, with its delivery address.

## User Roles and Workflows
- **Shopper**: fills a basket, checks out, pays, and follows the order.
- **Shop staff**: see the orders to send.

## Capabilities
1. The basket, with prices and tax.
2. Card payments, with errors explained.
3. Delivery addresses and shipping options.
4. Confirmation page and email.
5. Guest checkout, saved cards, discount codes, gift cards.

## Integrations
- A card payment provider.
- An email service.

## Business Constraints
- Card details are never stored by the shop: the payment provider keeps them.

## Scope and Boundaries
In scope: buying from the basket. Out of scope: returns and refunds (a later initiative).

## Blockers
None identified.

## Next Steps
Architecture proposal, then the backlog.
`;

const ARCHITECTURE_PROPOSAL = `# Architecture Proposal: Online checkout

## Context
The shop is a web application with a product catalogue; it has no checkout yet.

## Decisions
1. Payments go through the payment provider's hosted fields, so card numbers never reach the shop.
2. Orders are stored in the shop's existing database.

## Components
- Basket service, checkout pages, order service, email sender.

## Data
- \`orders\` and \`order_lines\` tables.

## Security
- No card data stored; the provider's tokens only.

## Observability
- Each order placed or refused is logged with its reason.

## Alternatives Considered
- A hosted checkout page: less control over the look, so not chosen.

## Risks
- The payment provider's sandbox differs from production in its errors.

## Open Questions
None identified.
`;

function validationReport(ref: WorkItemRef, spec: Spec): string {
  const steps = spec.criteria.map((c, i) => `${i + 1}. ${c.replace(/^Given /, "Set up: ").replace(/, when /, ". Do: ").replace(/, then /, ". Expected: ")}`);
  return `# Validation Report: ${ref.display} ${spec.title}

## Summary
${spec.summary}

## Acceptance Criteria
${spec.criteria.map((_, i) => `- AC-${i + 1}: met, covered by an automated test.`).join("\n")}

## Automated Tests
- ${spec.criteria.length} test${spec.criteria.length === 1 ? "" : "s"}, one for each criterion, all passing.

## Functional Validation
Tried in the browser against a local build: it behaves as the criteria say.

## Manual Test Script
${steps.join("\n")}

## Code Review
No blockers.

## Documentation
The shopper help pages are updated.

## Discrepancies and Decisions
None identified.
`;
}

export interface DemoOptions {
  /** The folder to create: it must not exist yet, or be empty. */
  dir: string;
  /** When the demo's history ends (milliseconds; default: now). */
  now?: number;
  /** Make the folder a git repository with a first commit (default: true). */
  git?: boolean;
}

export interface DemoItem {
  ref: string;
  title: string;
  type: string;
  state: State;
  owner: string | null;
}

export interface DemoResult {
  dir: string;
  /** What to try first, also in the folder's README.md. */
  guide: string;
  items: DemoItem[];
  /** The folder is a git repository (git was found). */
  git: boolean;
}

/** Create the demo folder, its configuration and its seeded history. */
export async function createDemo(opts: DemoOptions): Promise<DemoResult> {
  const dir = resolve(opts.dir);
  if (existsSync(dir) && readdirSync(dir).length) {
    throw new SdlcError(`${dir} is not empty`, [`A demo needs a folder of its own: remove ${dir}, or name a new folder (kw demo <folder>).`]);
  }
  const NOW = opts.now ?? Date.now();
  let t = NOW;
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  write(".kworum/config.yml", DEMO_CONFIG);
  write(".gitignore", ".kworum/memory.json\n");

  const mem = new MemoryProvider({ stateFile: join(dir, ".kworum", "memory.json"), filesRoot: dir, currentUser: { login: "alice" }, now: () => new Date(t).toISOString() });
  const as = (login: string) => {
    mem.setCurrentUser({ login });
    return createRuntime({ cwd: dir, tracker: mem, repo: mem, now: () => t }).service;
  };

  // Each step at a number of days before now; all steps of all items run in time order.
  const steps: { at: number; run: () => Promise<void> }[] = [];
  const at = (daysAgo: number, run: () => Promise<void>) => steps.push({ at: NOW - daysAgo * DAY, run });
  let jitter = 0;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  /**
   * One item's life: each stage at the days ago given, as far as it goes. `commit`: on accept,
   * the engineer commits to a date this many days on. `failed`: a first test run fails its last
   * step (the defect filed for it is an item of its own).
   */
  const item = (
    spec: Spec,
    plan: {
      parent?: () => WorkItemRef;
      by?: string;
      off?: number;
      created: number;
      ready?: [number, string];
      accepted?: [number, string];
      commit?: number;
      dev?: string;
      pr?: number;
      merged?: number;
      failed?: [number, string];
      tested?: number;
      uat?: number;
    },
  ) => {
    const off = plan.off ?? (jitter++ % 12) / 24; // a different hour of the day for each item
    const s: { ref?: WorkItemRef; pr?: PullRequestRef } = {};
    const ref = () => s.ref!;
    /** A test run's step results: all pass, or the last fails with what was seen. */
    const results = (fail?: string) =>
      spec.criteria.map((_, i) => (fail && i === spec.criteria.length - 1 ? { step: i + 1, result: "fail" as const, observed: fail } : { step: i + 1, result: "pass" as const, observed: "As expected." }));
    at(plan.created + off, async () => {
      const parent = plan.parent?.();
      s.ref = (
        await as(plan.by ?? "alice").create({
          type: spec.type ?? "feature",
          title: spec.title,
          summary: spec.summary,
          priority: spec.priority ?? "normal",
          acceptanceCriteria: spec.criteria.map((text, i) => ({ id: `AC-${i + 1}`, text })),
          ...(parent ? { links: [{ kind: "parent" as const, ref: parent }] } : {}),
        })
      ).ref;
    });
    if (plan.ready) at(plan.ready[0] + off, async () => void (await as(plan.ready![1]).transition(ref(), "mark-ready")));
    if (plan.accepted) {
      at(plan.accepted[0] + off, async () => {
        const committedDate = plan.commit ? { committedDate: day(t + plan.commit * DAY) } : {};
        await as(plan.accepted![1]).transition(ref(), "accept", committedDate);
      });
    }
    if (plan.pr !== undefined) {
      at(plan.pr + off, async () => {
        const dev = plan.dev ?? plan.accepted![1];
        const service = as(dev);
        const branch = branchName("feature/issue-{id}-{slug}", { ref: ref(), title: spec.title, type: spec.type ?? "feature" });
        const folder = `docs/sdlc/work/${ref().id}/`;
        write(`${folder}validation-report.md`, validationReport(ref(), spec));
        await service.update(ref(), { references: [folder] });
        await mem.createBranch(branch);
        s.pr = await mem.openPullRequest({ branch, title: `${ref().display} ${spec.title}`, body: `Delivers ${ref().display}. Validation report: ${folder}validation-report.md`, closes: [ref()] });
        await service.transition(ref(), "submit-for-review");
      });
    }
    if (plan.merged !== undefined) {
      at(plan.merged + off, async () => {
        mem.mergePullRequest(s.pr!, [{ login: "alice" }], new Date(t).toISOString());
        await as("bob").syncPullRequest(s.pr!);
      });
    }
    if (plan.failed) {
      at(plan.failed[0] + off, async () => void (await as("carol").recordTestRun(ref(), { environment: "test", steps: results(plan.failed![1]) })));
    }
    if (plan.tested !== undefined) {
      at(plan.tested + off, async () => {
        const service = as("carol");
        await service.recordTestRun(ref(), { environment: "test", steps: results() });
        await service.transition(ref(), "test-pass");
      });
    }
    if (plan.uat !== undefined) at(plan.uat + off, async () => void (await as("alice").transition(ref(), "uat-pass")));
    return { ref, pr: () => s.pr, off };
  };

  // The initiative, planned and with its architecture approved.
  const folder = "docs/sdlc/online-checkout/";
  let checkout!: WorkItemRef;
  at(50, async () => {
    checkout = (await as("alice").create({ type: "initiative", title: "Online checkout", summary: "Shoppers buy what is in their basket: pay, give an address, and get a confirmation.", references: [folder] })).ref;
  });
  at(47, async () => {
    write(`${folder}initiative-summary.md`, INITIATIVE_SUMMARY);
    await as("alice").transition(checkout, "summary-complete");
  });
  at(42, async () => {
    write(`${folder}architecture-proposal.md`, ARCHITECTURE_PROPOSAL);
    await as("alice").transition(checkout, "approve-architecture");
  });
  const parent = () => checkout;

  // Released work: a release a week.
  for (const r of RELEASES) {
    const d = r.daysAgo;
    for (const { defect, late, ...spec } of r.items) {
      const start = { parent, created: d + 10, ready: [d + 9, "alice"] as [number, string], accepted: [d + 8, "bob"] as [number, string], commit: late ? 6 : 9, pr: d + 5 };
      if (!defect) {
        item(spec, { ...start, merged: d + 4, tested: d + 3, uat: d + 1 });
        continue;
      }
      // The first test run fails; carol files a defect, bob fixes it, and both pass.
      const feature = item(spec, { ...start, merged: d + 4.5, failed: [d + 4, defect.observed], tested: d + 2.4, uat: d + 1 });
      item(defect.spec, { parent: feature.ref, by: "carol", off: feature.off, created: d + 3.99, dev: "bob", pr: d + 3.5, merged: d + 3, tested: d + 2.6, uat: d + 0.99 });
    }
    at(d, async () => void (await as("alice").release(r.version)));
  }

  // Work in flight: one item in each state.
  const open = {
    history: item(OPEN.history, { parent, created: 20, ready: [19, DEMO_USER], accepted: [16, "bob"], commit: 18, pr: 10, merged: 8, tested: 4 }),
    lookup: item(OPEN.lookup, { parent, created: 18, ready: [17, "alice"], accepted: [12, "bob"], commit: 10 }),
    savedCards: item(OPEN.savedCards, { parent, created: 18, ready: [16, "alice"] }),
    guest: item(OPEN.guest, { parent, created: 16, ready: [15, "alice"], accepted: [9, "bob"], commit: 10, pr: 2 }),
    shipping: item(OPEN.shipping, { parent, created: 14, ready: [13, "alice"], accepted: [10, "bob"], commit: 12, pr: 5, merged: 3 }),
    discounts: item(OPEN.discounts, { parent, created: 12, ready: [11, "alice"], accepted: [3, DEMO_USER], commit: 7 }),
    email: item(OPEN.email, { parent, created: 6, ready: [5, "alice"] }),
    giftCards: item(OPEN.giftCards, { parent, created: 2 }),
    bug: item(ROUNDING_BUG, { created: 1, by: "carol" }),
  };
  let loyalty!: WorkItemRef;
  at(3, async () => {
    loyalty = (await as("alice").create({ type: "initiative", title: "Loyalty points", summary: "Shoppers earn points on each order and spend them at checkout.", references: ["docs/sdlc/loyalty-points/"] })).ref;
  });

  steps.sort((a, b) => a.at - b.at);
  for (const s of steps) {
    t = s.at;
    await s.run();
  }
  t = NOW;
  mem.setCurrentUser({ login: DEMO_USER });

  const all = await mem.query({});
  const items: DemoItem[] = all.map((i) => ({ ref: i.ref.display, title: i.title, type: i.type, state: i.state, owner: i.owner?.login ?? null }));
  const pr = open.guest.pr()!;
  const guide = demoGuide({
    dir,
    checkout: checkout.display,
    loyalty: loyalty.display,
    released: all.filter((i) => i.state === "released" && i.type !== "initiative").length,
    open: all.filter((i) => i.state !== "released" && i.state !== "cancelled" && i.links.some((l) => l.kind === "parent" && l.ref.id === checkout.id)).length,
    pr: pr.id,
    refs: Object.fromEntries(Object.entries(open).map(([k, v]) => [k, v.ref().display])) as Record<keyof typeof open, string>,
  });
  write("README.md", `# Kworum demo\n\n${guide}\n`);

  let git = opts.git ?? true;
  if (git) {
    const g = new Git(dir);
    try {
      g.run(["init", "--quiet", "--initial-branch=main"]);
      g.run(["add", "--all"]);
      g.run(["-c", `user.name=${DEMO_USER}`, "-c", "user.email=you@example.invalid", "commit", "--quiet", "--message", "The demo shop's checkout, six weeks in"]);
    } catch {
      git = false;
    }
  }
  return { dir, guide, items, git };
}

function demoGuide(d: { dir: string; checkout: string; loyalty: string; released: number; open: number; pr: string; refs: Record<string, string> }): string {
  const r = d.refs;
  const id = (ref: string) => ref.replace(/^#/, "");
  return `An online shop's checkout, six weeks in, in ${d.dir}.

The team is alice (product owner and architect), bob (engineer) and carol (tester). You are
"${DEMO_USER}", in every role, so every queue is yours to try.

${d.checkout} Online checkout is in delivery: ${d.released} items released, ${d.open} still open.
${d.loyalty} Loyalty points is not planned yet.

  ${r.bug!.padEnd(4)} intake       a bug carol filed: refine it and mark it ready
  ${r.giftCards!.padEnd(4)} intake       Gift cards: no acceptance criteria yet
  ${r.email!.padEnd(4)} ready        Order confirmation email: ready for an engineer to accept
  ${r.savedCards!.padEnd(4)} ready        Saved cards: waiting longer than the team's limit
  ${r.discounts!.padEnd(4)} development  Discount codes: yours to build
  ${r.lookup!.padEnd(4)} development  Address lookup: bob's, for twelve days
  ${r.guest!.padEnd(4)} review       Guest checkout: bob's pull request !${d.pr} waits for a review
  ${r.shipping!.padEnd(4)} testing      Shipping options: ready to test
  ${r.history!.padEnd(4)} uat          Order history: waiting for your acceptance

In a terminal, in the folder:

  kw next                       what waits for you, most urgent first
  kw get ${id(r.discounts!).padEnd(22)} an item, its gate and the transitions open to you
  kw review ${d.pr.padEnd(19)} bob's pull request, with pr-validate's checks
  kw review ${d.pr} approve --comment "Checked against the criteria"
  kw demo merge ${d.pr.padEnd(15)} merge it, as the hosting service would: the item moves to testing
  kw dashboard                  flow and quality over 30 days, with the forecast
  kw nudge --dry-run            the reminders the daily sweep would leave
  kw release 1.5.0              release what passed UAT (after /kw:uat)

In Claude Code, opened in the folder (with the plugin: kw install):

  /kw:next                      what to do now
  /kw:dev-work ${id(r.discounts!).padEnd(17)}build Discount codes, tests first
  /kw:pr-review ${d.pr.padEnd(16)}review bob's pull request
  /kw:test-queue                test Shipping options against its manual test script
  /kw:uat                       accept Order history
  /kw:plan-initiative ${id(d.loyalty).padEnd(10)}plan Loyalty points from your notes

There is no hosted repository: pull requests are opened from your local branches, and
\`kw demo merge <number>\` merges one once pr-validate passes. Your own pull request needs
someone else's approval, so act as bob for that: KWORUM_USER=bob kw review <number> approve
(in PowerShell, $env:KWORUM_USER="bob" first, and Remove-Item Env:KWORUM_USER after).

Start again by deleting the folder and running kw demo again.`;
}

export interface DemoMerge {
  pullRequest: string;
  /** The local branch merged into the default branch, if the pull request came from one. */
  branch?: string;
  results: SyncResult[];
}

/**
 * Merge a pull request in a demo, as the hosting service would: only once pr-validate passes
 * (read from its local branch, if it has one, or the working tree), then what the merge
 * triggers runs (review → testing).
 */
export async function mergeDemoPullRequest(rt: Runtime, input: string, opts: { now?: number } = {}): Promise<DemoMerge> {
  const mem = rt.service.repo;
  if (!(mem instanceof MemoryProvider)) {
    throw new SdlcError("kw demo merge works in a demo only", [`This repository uses the ${rt.config.tracker.backend} backend: merge the pull request where it is hosted, and the SDLC follows.`]);
  }
  const id = input.replace(/^[#!]/, "");
  const ref: PullRequestRef = { backend: "memory", id, display: `!${id}` };
  const pr = await mem.pullRequest(ref).catch(() => null);
  if (!pr) throw new SdlcError(`No pull request !${id}`, ["kw review lists the pull requests waiting for your review; kw get <item> names an item's."]);
  if (pr.state !== "open") throw new SdlcError(`!${id} is ${pr.state}`, ["Only an open pull request can be merged."]);

  const git = new Git(rt.root);
  const local = git.isRepo() && git.tryRun(["rev-parse", "--verify", "--quiet", `refs/heads/${pr.branch}`]) !== null;
  const readFile = async (path: string) => {
    if (local) return git.tryRun(["show", `${pr.branch}:${path}`]);
    const full = join(rt.root, path);
    return existsSync(full) ? readFileSync(full, "utf8") : null;
  };
  const v = await rt.service.validatePullRequest(pr.ref, { readFile });
  if (!v.passed) throw new SdlcError(`!${id} cannot be merged yet: pr-validate does not pass`, v.checks.filter((c) => !c.passed).map((c) => `${c.name}: ${c.detail}`));

  if (local) {
    const base = pr.base ?? "main";
    if (git.run(["status", "--porcelain"]).trim()) {
      throw new SdlcError(`!${id} not merged`, ["The working tree has changes that are not committed: commit or stash them first, so the merge cannot lose them."]);
    }
    git.run(["switch", "--quiet", base]);
    git.run(["-c", `user.name=${DEMO_USER}`, "-c", "user.email=you@example.invalid", "merge", "--no-ff", "--quiet", "--no-edit", pr.branch]);
  }
  mem.mergePullRequest(pr.ref, pr.approvals, new Date(opts.now ?? Date.now()).toISOString());
  const results = await rt.service.syncPullRequest(pr.ref);
  return { pullRequest: pr.ref.display, ...(local ? { branch: pr.branch } : {}), results };
}
