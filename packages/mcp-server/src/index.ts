/**
 * The kw MCP server: the only door skills use to reach the tracker. Every write goes through
 * SdlcService, so gate rules, role checks and the audit trail apply to agents automatically.
 * Tool names and arguments use SDLC vocabulary only, never backend concepts.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  FLAGS,
  LINK_KINDS,
  PRIORITIES,
  SEVERITIES,
  REVIEW_VERDICTS,
  ROLES,
  SdlcError,
  STATES,
  STEP_RESULTS,
  WORK_ITEM_TYPES,
  branchName,
  renderDashboard,
  renderForecasts,
  renderPlanStatus,
  reviewCriteria,
  type Criterion,
  type PullRequestInfo,
  type ReviewVerdict,
  type Severity,
  type Role,
  type TestStepResult,
  type WorkItem,
  type WorkItemLink,
  STANDARDS_DOMAINS,
  KWORUM_VERSION,
} from "@kworum-sdlc/core";
import { createBacklogFromFile, type Runtime } from "@kworum-sdlc/runtime";

export const SERVER_NAME = "kw";
export const SERVER_VERSION = KWORUM_VERSION;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (value: unknown): ToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

const fail = (e: unknown): ToolResult => {
  const message =
    e instanceof SdlcError
      ? JSON.stringify({ error: e.message.split("\n")[0], reasons: e.reasons }, null, 2)
      : e instanceof Error
        ? e.message
        : String(e);
  return { content: [{ type: "text", text: message }], isError: true };
};

/** Criteria may arrive as plain strings (ids assigned in order) or {id, text}. */
const CriteriaInput = z
  .array(z.union([z.string().min(1), z.object({ id: z.string().regex(/^AC-\d+$/), text: z.string().min(1) })]))
  .describe('Acceptance criteria, ideally "Given …, when …, then …". Strings get ids AC-1, AC-2… in order.');

function toCriteria(input: z.infer<typeof CriteriaInput> | undefined): Criterion[] | undefined {
  if (!input) return undefined;
  return input.map((c, i) => (typeof c === "string" ? { id: `AC-${i + 1}`, text: c } : c));
}

const DodInput = z
  .array(z.union([z.string().min(1), z.object({ text: z.string().min(1), done: z.boolean() })]))
  .describe("Definition of Done checklist (tasks).");

const toDod = (input: z.infer<typeof DodInput> | undefined) =>
  input?.map((d) => (typeof d === "string" ? { text: d, done: false } : d));

const RefArg = z.string().min(1).describe('A work item reference, e.g. "#42" or "42".');

/** One line's worth of an item, for lists. */
function brief(item: WorkItem) {
  return {
    ref: item.ref.display,
    type: item.type,
    title: item.title,
    state: item.state,
    flags: item.flags,
    owner: item.owner?.login ?? null,
    priority: item.priority,
    ...(item.severity ? { severity: item.severity } : {}),
    url: item.url,
  };
}

function pullRequestBrief(pr: PullRequestInfo) {
  return {
    pullRequest: pr.ref.display,
    url: pr.ref.url,
    title: pr.title,
    state: pr.state,
    author: pr.author?.login ?? null,
    branch: pr.branch,
    base: pr.base ?? null,
    approvals: pr.approvals.map((p) => p.login),
    workItems: pr.workItems.map((w) => w.display),
  };
}

/** Compact view of an item for agents. */
function present(item: WorkItem, gate?: string) {
  return {
    ref: item.ref.display,
    type: item.type,
    title: item.title,
    state: item.state,
    ...(gate ? { gate } : {}),
    flags: item.flags,
    owner: item.owner?.login ?? null,
    priority: item.priority,
    ...(item.severity ? { severity: item.severity } : {}),
    summary: item.summary,
    acceptanceCriteria: item.acceptanceCriteria,
    definitionOfDone: item.definitionOfDone,
    references: item.references,
    links: item.links.map((l) => ({ kind: l.kind, ref: l.ref.display })),
    notes: item.notes || undefined,
    url: item.url,
  };
}

export function createSdlcMcpServer(getRuntime: () => Runtime | Promise<Runtime>): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "SDLC work tracking. Use these tools (never gh/az or labels directly) to read and move work items. " +
        "Transitions are checked against the SDLC gate rules and the caller's roles; a refusal lists reasons a person can act on. " +
        "Call kw_check_transition before kw_transition when unsure, and relay refusal reasons verbatim.",
    },
  );

  const run =
    <A,>(fn: (rt: Runtime, args: A) => Promise<unknown> | unknown) =>
    async (args: A): Promise<ToolResult> => {
      try {
        return ok(await fn(await getRuntime(), args));
      } catch (e) {
        return fail(e);
      }
    };

  server.registerTool(
    "kw_whoami",
    { title: "Who am I", description: "The current user and their SDLC roles.", inputSchema: {} },
    run(async (rt) => rt.service.whoami()),
  );

  server.registerTool(
    "kw_gate_rules",
    {
      title: "Gate rules",
      description: "The SDLC states and transitions (who may perform each, and its preconditions).",
      inputSchema: {},
    },
    run((rt) => ({
      states: rt.service.gates.config.states,
      transitions: rt.service.gates.config.transitions.map((t) => ({
        name: t.name,
        from: t.from,
        to: t.to,
        by: t.system ? "automation" : t.roles,
        types: t.types,
        requires: t.requires,
        selfApproval: t.selfApproval,
      })),
      creation: rt.service.gates.config.creation,
    })),
  );

  server.registerTool(
    "kw_get_work_item",
    {
      title: "Get work item",
      description: "A work item with its gate, and which transitions the current user can perform now (with reasons if not).",
      inputSchema: { ref: RefArg },
    },
    run(async (rt, { ref }: { ref: string }) => {
      const view = await rt.service.view(ref);
      return {
        ...present(view.item, view.gate),
        transitions: view.transitions.map((t) => ({
          name: t.transition,
          to: t.to,
          allowed: t.allowed,
          reasons: t.reasons,
          warnings: t.warnings,
        })),
      };
    }),
  );

  server.registerTool(
    "kw_query_work_items",
    {
      title: "Query work items",
      description: 'Find work items by state, type, flags, owner ("me", "none" or a login) or parent.',
      inputSchema: {
        states: z.array(z.enum(STATES)).optional(),
        types: z.array(z.enum(WORK_ITEM_TYPES)).optional(),
        flags: z.array(z.enum(FLAGS)).optional(),
        owner: z.string().optional(),
        parent: RefArg.optional(),
        limit: z.number().int().positive().max(500).optional(),
      },
    },
    run(async (rt, a: { states?: WorkItem["state"][]; types?: WorkItem["type"][]; flags?: WorkItem["flags"]; owner?: string; parent?: string; limit?: number }) => {
      let owner: string | null | undefined = a.owner;
      if (owner === "none") owner = null;
      else if (owner === "me") owner = (await rt.service.currentUser()).login;
      const items = await rt.service.query({
        states: a.states,
        types: a.types,
        flags: a.flags,
        owner,
        parent: a.parent ? rt.service.ref(a.parent) : undefined,
        limit: a.limit,
      });
      return items.map((i) => ({
        ref: i.ref.display,
        type: i.type,
        title: i.title,
        state: i.state,
        flags: i.flags,
        owner: i.owner?.login ?? null,
        priority: i.priority,
      }));
    }),
  );

  server.registerTool(
    "kw_queue",
    {
      title: "Work queue",
      description:
        "Work items waiting for a transition, most urgent first (priority; then defects, bugs, features; then oldest), in full. " +
        "Each says whether the current user may perform the transition now (with the reasons if not: unmet dependencies, an initiative whose architecture is not approved, a needs-clarification flag) " +
        "and lists mechanical findings on its acceptance criteria. transition 'accept' with states ['ready'] is the engineers' queue.",
      inputSchema: {
        transition: z.string().min(1).describe("e.g. accept"),
        states: z.array(z.enum(STATES)).optional().describe("Only these of the transition's from-states."),
        limit: z.number().int().positive().max(200).optional(),
      },
    },
    run(async (rt, a: { transition: string; states?: WorkItem["state"][]; limit?: number }) =>
      (await rt.service.queue(a.transition, { states: a.states, limit: a.limit })).map((e) => ({
        ...present(e.item),
        allowed: e.evaluation.allowed,
        reasons: e.evaluation.reasons,
        warnings: e.evaluation.warnings,
        criteriaFindings: e.criteriaFindings,
      })),
    ),
  );

  server.registerTool(
    "kw_standards",
    {
      title: "Organization standards",
      description:
        "The organization's standards for a domain, which planning documents follow: architecture (read by propose-architecture) or devops (read by request-infrastructure). " +
        "Returns where they come from and up to three markdown files: options (the approved choices and when to pick each; versions are looked up live, never taken from here), " +
        "instructions (rules the document must follow and what the reviewer checks) and template (the document to fill in; when missing, use the skill's own).",
      inputSchema: { domain: z.enum(STANDARDS_DOMAINS).describe("architecture or devops") },
    },
    run(async (rt, a: { domain: (typeof STANDARDS_DOMAINS)[number] }) => rt.standards(a.domain)),
  );

  server.registerTool(
    "kw_dashboard",
    {
      title: "SDLC dashboard",
      description:
        "Flow and quality measures for the repository's work, over the last N days (default 30): open items by state and owner, " +
        "what needs attention (blocked, needs clarification, longest in their stage, over a work-in-progress limit), time in each stage, cycle time (accepted → done), " +
        "test pass rate and first-time pass, the escape rate (problems found in UAT or after release), and when each open initiative will be done. Returns markdown to show, and the numbers.",
      inputSchema: { days: z.number().int().positive().max(365).optional().describe("The period, in days (default 30).") },
    },
    run(async (rt, a: { days?: number }) => {
      const dashboard = await rt.service.dashboard({ days: a.days });
      return { markdown: renderDashboard(dashboard), dashboard };
    }),
  );

  server.registerTool(
    "kw_forecast",
    {
      title: "Forecast initiatives",
      description:
        "When each open initiative (or the one given) will be done: the dates by which its remaining work items are finished with 50%, 85% and 95% likelihood, " +
        "from how many items the team finished each week (a Monte Carlo simulation; no estimates). Says why when there is no forecast " +
        "(no work items yet, all done, or too little history). Returns markdown to show, and the numbers.",
      inputSchema: {
        ref: z.string().optional().describe("An initiative, e.g. #12. Default: every open initiative."),
        weeks: z.number().int().positive().max(52).optional().describe("Weeks of the team's throughput to sample (default 12)."),
      },
    },
    run(async (rt, a: { ref?: string; weeks?: number }) => {
      const forecasts = await rt.service.forecast({ ...(a.ref ? { ref: a.ref } : {}), ...(a.weeks ? { weeks: a.weeks } : {}) });
      return { markdown: renderForecasts(forecasts), forecasts };
    }),
  );

  server.registerTool(
    "kw_next",
    {
      title: "What next",
      description:
        "What the current user can do now, by role: each queue their roles act on (the gate rules' queues, e.g. 'Ready to accept', 'Ready to test', 'Waiting for UAT', 'To refine and mark ready'), " +
        "with the items they own or nobody owns, most urgent first; then their other unfinished items with the transitions they could perform (and why not, when not).",
      inputSchema: { limit: z.number().int().positive().max(100).optional().describe("Items per queue.") },
    },
    run(async (rt, a: { limit?: number }) => {
      const v = await rt.service.next({ limit: a.limit });
      return {
        person: v.person.login,
        roles: v.roles,
        queues: v.queues.map((q) => ({
          label: q.label,
          transition: q.transition,
          items: q.entries.map((e) => ({ ...brief(e.item), allowed: e.evaluation.allowed, reasons: e.evaluation.reasons })),
        })),
        mine: v.mine.map((m) => ({
          ...brief(m.item),
          canDo: m.next.filter((e) => e.allowed).map((e) => e.transition),
          blocked: m.next.filter((e) => !e.allowed).map((e) => ({ transition: e.transition, reasons: e.reasons })),
        })),
      };
    }),
  );

  server.registerTool(
    "kw_plan_status",
    {
      title: "Planning status",
      description:
        "Where an initiative's planning stands: each step in order (Initiative Summary, Architecture Proposal, backlog, foundation tasks, " +
        "Infrastructure Request, closing it), whether it is done, being written, in review, or waiting, who takes it and with which skill, and the next step. " +
        "Without a ref: every open initiative. Returns markdown to show, and the steps.",
      inputSchema: { ref: RefArg.optional().describe("The initiative; omit for every open initiative.") },
    },
    run(async (rt, a: { ref?: string }) => {
      const plans = await rt.service.planStatus(a.ref);
      return { markdown: plans.map(renderPlanStatus).join("\n\n---\n\n") || "No open initiatives.", plans };
    }),
  );

  server.registerTool(
    "kw_record_test_run",
    {
      title: "Record a test run",
      description:
        "Record a tester's results for a work item's manual test script (the Manual Test Script in its merged validation report), as a comment on the item. " +
        "test-pass needs the last run since the item entered testing to pass every step. The item must be in testing or uat. " +
        "Returns the script's steps and what is still missing or failing.",
      inputSchema: {
        ref: RefArg,
        environment: z.string().min(1).describe('Where it was tested: "local (docker compose)", "staging", a URL.'),
        version: z.string().optional().describe("What was tested: a commit, build or version."),
        steps: z
          .array(
            z.object({
              step: z.number().int().positive().describe("The step's number in the Manual Test Script."),
              result: z.enum(STEP_RESULTS),
              observed: z.string().min(1).describe("What actually happened."),
              evidence: z.array(z.string().min(1)).optional().describe("Links or paths: screenshots, recordings, logs."),
            }),
          )
          .min(1),
        notes: z.string().optional(),
      },
    },
    run(async (rt, a: { ref: string; environment: string; version?: string; steps: TestStepResult[]; notes?: string }) => {
      const { ref, ...run } = a;
      return rt.service.recordTestRun(ref, run);
    }),
  );

  server.registerTool(
    "kw_test_runs",
    {
      title: "Test runs",
      description: "The test runs recorded on a work item, oldest first, and its manual test script's step numbers (null when the validation report cannot be read).",
      inputSchema: { ref: RefArg },
    },
    run(async (rt, a: { ref: string }) => rt.service.testRuns(a.ref)),
  );

  server.registerTool(
    "kw_create_work_item",
    {
      title: "Create work item",
      description:
        "Create a work item. Its starting state and allowed creators come from the gate rules (e.g. features start in intake; tasks start in development and need a Definition of Done; defects need a parent). A bug for a production problem that cannot wait can be expedited (an engineer or the product owner, with the reason as comment): it goes straight to development, owned by its creator, and on merge skips testing and UAT; the dashboard lists it for review afterwards.",
      inputSchema: {
        type: z.enum(WORK_ITEM_TYPES),
        title: z.string().min(3),
        summary: z.string().min(1),
        acceptanceCriteria: CriteriaInput.optional(),
        definitionOfDone: DodInput.optional(),
        priority: z.enum(PRIORITIES).optional(),
        severity: z.enum(SEVERITIES).optional().describe("Bugs and defects only: how bad it is (critical, major, minor), beside priority (how soon)."),
        expedite: z.boolean().optional().describe("Bugs only: a production problem that cannot wait. Needs comment."),
        comment: z.string().optional().describe("With expedite: why it cannot wait."),
        references: z.array(z.string()).optional().describe("Requirement ids, decision ids, document paths."),
        parent: RefArg.optional(),
        blockedBy: z.array(RefArg).optional(),
        regressionOf: RefArg.optional().describe("Bugs only: the released item whose behaviour this bug breaks (a regression)."),
        notes: z.string().optional(),
      },
    },
    run(async (rt, a: {
      type: WorkItem["type"]; title: string; summary: string; acceptanceCriteria?: z.infer<typeof CriteriaInput>;
      definitionOfDone?: z.infer<typeof DodInput>; priority?: WorkItem["priority"]; references?: string[];
      parent?: string; blockedBy?: string[]; regressionOf?: string; notes?: string; severity?: Severity; expedite?: boolean; comment?: string;
    }) => {
      const links: WorkItemLink[] = [];
      if (a.parent) links.push({ kind: "parent", ref: rt.service.ref(a.parent) });
      for (const b of a.blockedBy ?? []) links.push({ kind: "blocked-by", ref: rt.service.ref(b) });
      if (a.regressionOf) links.push({ kind: "regression-of", ref: rt.service.ref(a.regressionOf) });
      const { ref, warnings, flaggedParent, expedited } = await rt.service.create({
        type: a.type,
        title: a.title,
        summary: a.summary,
        acceptanceCriteria: toCriteria(a.acceptanceCriteria),
        definitionOfDone: toDod(a.definitionOfDone),
        priority: a.priority,
        ...(a.severity ? { severity: a.severity } : {}),
        references: a.references,
        links,
        notes: a.notes,
      }, { ...(a.expedite ? { expedite: true } : {}), comment: a.comment });
      const item = await rt.service.tracker.get(ref);
      return { created: present(item, rt.service.gates.gateOf(item.state)), warnings, ...(flaggedParent ? { flaggedParent } : {}), ...(expedited ? { expedited } : {}) };
    }),
  );

  server.registerTool(
    "kw_update_work_item",
    {
      title: "Update work item",
      description: "Change a work item's content (not its state or owner: use transitions and kw_assign for those).",
      inputSchema: {
        ref: RefArg,
        title: z.string().min(3).optional(),
        summary: z.string().optional(),
        acceptanceCriteria: CriteriaInput.optional(),
        definitionOfDone: DodInput.optional(),
        priority: z.enum(PRIORITIES).optional(),
        severity: z.enum(SEVERITIES).nullable().optional().describe("Bugs and defects only; null clears it."),
        references: z.array(z.string()).optional(),
        notes: z.string().optional(),
      },
    },
    run(async (rt, a: {
      ref: string; title?: string; summary?: string; acceptanceCriteria?: z.infer<typeof CriteriaInput>;
      definitionOfDone?: z.infer<typeof DodInput>; priority?: WorkItem["priority"]; references?: string[]; notes?: string; severity?: Severity | null;
    }) => {
      await rt.service.update(a.ref, {
        title: a.title,
        summary: a.summary,
        acceptanceCriteria: toCriteria(a.acceptanceCriteria),
        definitionOfDone: toDod(a.definitionOfDone),
        priority: a.priority,
        ...(a.severity !== undefined ? { severity: a.severity } : {}),
        references: a.references,
        notes: a.notes,
      });
      return present(await rt.service.tracker.get(rt.service.ref(a.ref)));
    }),
  );

  const transitionArgs = {
    ref: RefArg,
    transition: z.string().min(1).describe("Transition name from kw_gate_rules, e.g. mark-ready, accept, reject."),
    comment: z.string().optional().describe("Why; required by some transitions (reject, cancel)."),
  };

  server.registerTool(
    "kw_check_transition",
    {
      title: "Check transition",
      description: "Dry run: would this transition be allowed for the current user right now? Returns reasons and warnings.",
      inputSchema: transitionArgs,
    },
    run(async (rt, a: { ref: string; transition: string; comment?: string }) =>
      rt.service.evaluate(a.ref, a.transition, { comment: a.comment }),
    ),
  );

  server.registerTool(
    "kw_transition",
    {
      title: "Transition work item",
      description:
        "Move a work item through a gate. Enforces roles, preconditions and separation of duties; sets the next owner; writes an audit comment.",
      inputSchema: {
        ...transitionArgs,
        committedDate: z
          .string()
          .optional()
          .describe("accept only: the date (YYYY-MM-DD) the engineer commits to having the work done by (released, or UAT passed). Optional; ask the engineer."),
      },
    },
    run(async (rt, a: { ref: string; transition: string; comment?: string; committedDate?: string }) => {
      const r = await rt.service.transition(a.ref, a.transition, { comment: a.comment, ...(a.committedDate ? { committedDate: a.committedDate } : {}) });
      return {
        transition: r.evaluation.transition,
        from: r.evaluation.from,
        to: r.evaluation.to,
        owner: r.owner?.login ?? null,
        warnings: r.evaluation.warnings,
        ...(r.unblocked ? { unblocked: r.unblocked } : {}),
        ...(r.followed ? { followed: r.followed } : {}),
        ...(r.laneRefused ? { laneRefused: r.laneRefused } : {}),
        item: present(r.item, rt.service.gates.gateOf(r.item.state)),
      };
    }),
  );

  server.registerTool(
    "kw_transition_queue",
    {
      title: "Transition a whole queue",
      description:
        "Make one transition on every item in its queue, with one comment: batched UAT sign-off (uat-pass), for example. Each item goes through the gates on its own; those refused are listed with the reasons, and the rest still move. Use dryRun first and show the list.",
      inputSchema: {
        transition: z.string().describe("A queue's transition, e.g. uat-pass."),
        comment: z.string().optional(),
        dryRun: z.boolean().optional(),
      },
    },
    run(async (rt, a: { transition: string; comment?: string; dryRun?: boolean }) => rt.service.transitionQueue(a.transition, { comment: a.comment, dryRun: a.dryRun })),
  );

  server.registerTool(
    "kw_commit",
    {
      title: "Commit to a done-by date",
      description:
        "Commit to the date (YYYY-MM-DD) an accepted work item will be done by (released, or UAT passed), or move it. Moving a date needs a comment saying why. The item's owner or an engineer may. The dashboard measures commitment reliability against the first date committed to.",
      inputSchema: { ref: RefArg, date: z.string().describe("YYYY-MM-DD"), comment: z.string().optional().describe("Why the date moves (required when changing one).") },
    },
    run(async (rt, a: { ref: string; date: string; comment?: string }) => rt.service.commit(a.ref, a.date, { comment: a.comment })),
  );

  server.registerTool(
    "kw_release",
    {
      title: "Release a version",
      description:
        "Release every work item whose UAT has passed, in a version (ADR-012), and return the release notes. Only where the repository releases by hand (release.trigger: manual), by a role in release.roles (the product owner by default); a repository that releases by deployment or tag refuses, saying so. Use dryRun first to show what would be released.",
      inputSchema: {
        version: z.string().describe('The version, e.g. "1.4.0" or "v1.4.0".'),
        dryRun: z.boolean().optional().describe("List what would be released, and the notes, changing nothing."),
        comment: z.string().optional().describe("Added to each item's release comment."),
      },
    },
    run(async (rt, a: { version: string; dryRun?: boolean; comment?: string }) => rt.service.release(a.version, { dryRun: a.dryRun, comment: a.comment })),
  );

  server.registerTool(
    "kw_release_notes",
    {
      title: "Release notes",
      description: "The release notes of a released version (markdown): its features, bug fixes and other changes, each linked to its work item.",
      inputSchema: { version: z.string() },
    },
    run(async (rt, a: { version: string }) => rt.service.releaseNotes(a.version)),
  );

  server.registerTool(
    "kw_assign",
    {
      title: "Reassign work item",
      description: "Hand a work item to someone (login) or back to the queue (null). Recorded with an audit comment.",
      inputSchema: { ref: RefArg, login: z.string().nullable(), comment: z.string().optional() },
    },
    run(async (rt, a: { ref: string; login: string | null; comment?: string }) => {
      await rt.service.assign(a.ref, a.login, { comment: a.comment });
      return { ref: a.ref, owner: a.login };
    }),
  );

  server.registerTool(
    "kw_comment",
    { title: "Comment", description: "Add a markdown comment to a work item.", inputSchema: { ref: RefArg, markdown: z.string().min(1) } },
    run(async (rt, a: { ref: string; markdown: string }) => {
      await rt.service.comment(a.ref, a.markdown);
      return { ok: true };
    }),
  );

  server.registerTool(
    "kw_comments",
    {
      title: "Read comments",
      description: "A work item's comments, oldest first (e.g. the question behind a rejection or a revise-summary). Use limit for the most recent ones.",
      inputSchema: { ref: RefArg, limit: z.number().int().positive().max(100).optional() },
    },
    run(async (rt, a: { ref: string; limit?: number }) =>
      (await rt.service.tracker.comments(rt.service.ref(a.ref), { limit: a.limit })).map((c) => ({ author: c.author?.login ?? null, at: c.at, body: c.body })),
    ),
  );

  server.registerTool(
    "kw_link",
    {
      title: "Link work items",
      description:
        "Link two work items (parent, blocks, blocked-by, relates, regression-of). The inverse link is recorded too. regression-of links a bug to the released item whose behaviour it breaks.",
      inputSchema: { from: RefArg, kind: z.enum(LINK_KINDS), to: RefArg },
    },
    run(async (rt, a: { from: string; kind: WorkItemLink["kind"]; to: string }) => {
      await rt.service.link(a.from, a.kind, a.to);
      return { ok: true };
    }),
  );

  server.registerTool(
    "kw_history",
    { title: "History", description: "State, owner and flag changes of a work item, oldest first.", inputSchema: { ref: RefArg } },
    run(async (rt, a: { ref: string }) =>
      (await rt.service.history(a.ref)).map((e) => ({ ...e, ref: e.ref.display, actor: e.actor?.login ?? null })),
    ),
  );

  server.registerTool(
    "kw_branch_name",
    {
      title: "Branch name",
      description: "The branch name the SDLC convention gives a work item.",
      inputSchema: { ref: RefArg },
    },
    run(async (rt, a: { ref: string }) => {
      const item = await rt.service.tracker.get(rt.service.ref(a.ref));
      return branchName(rt.config.repo?.branchPattern ?? "feature/issue-{id}-{slug}", item);
    }),
  );

  server.registerTool(
    "kw_lint_document",
    {
      title: "Lint stage document",
      description:
        "Check a stage document (initiative-summary, architecture-proposal, infrastructure-request, foundation-plan, validation-report) has every required section, non-empty.",
      inputSchema: {
        type: z.string().min(1),
        markdown: z.string().optional(),
        path: z.string().optional().describe("Path relative to the repo root, instead of markdown."),
      },
    },
    run((rt, a: { type: string; markdown?: string; path?: string }) => {
      if (!a.markdown && !a.path) throw new Error("Give markdown or path.");
      const text = a.markdown ?? readFileSync(isAbsolute(a.path!) ? a.path! : join(rt.root, a.path!), "utf8");
      return rt.service.lint(text, a.type);
    }),
  );

  server.registerTool(
    "kw_review_criteria",
    {
      title: "Review acceptance criteria",
      description:
        "Mechanical review of acceptance criteria: Given/When/Then shape, vague words, ambiguity, placeholders, duplicates. Judgment (missing scenarios, testability) is the quality-validator's job.",
      inputSchema: { criteria: CriteriaInput },
    },
    run((_rt, a: { criteria: z.infer<typeof CriteriaInput> }) => {
      const findings = reviewCriteria(toCriteria(a.criteria) ?? []);
      return { ok: findings.length === 0, findings };
    }),
  );

  server.registerTool(
    "kw_create_backlog",
    {
      title: "Create backlog from a plan file",
      description:
        "Create the work items of a reviewed plan file (a backlog plan, or a foundation plan of tasks) under its initiative. Validates everything first and creates nothing if any problem is found. " +
        "Always run with dryRun first and show the result. Created items' references are written back into the file; items that already have one are skipped, so a failed run can be repeated.",
      inputSchema: {
        path: z.string().min(1).describe("Plan file, relative to the repository root (e.g. docs/sdlc/<initiative>/backlog-plan.md or foundation-plan.md)."),
        dryRun: z.boolean().optional(),
        markReady: z.boolean().optional().describe("Move created features and bugs to ready (needs the product-owner role)."),
        initiative: RefArg.optional().describe("The parent initiative, if the file does not name one."),
      },
    },
    run(async (rt, a: { path: string; dryRun?: boolean; markReady?: boolean; initiative?: string }) =>
      createBacklogFromFile(rt, a.path, { dryRun: a.dryRun, markReady: a.markReady, initiative: a.initiative }),
    ),
  );

  server.registerTool(
    "kw_open_pull_request",
    {
      title: "Open pull request",
      description:
        "Open a pull request for a pushed branch (e.g. a stage document for review). Reviewers can be logins or SDLC roles; merging the pull request is the document's approval.",
      inputSchema: {
        branch: z.string().min(1),
        base: z.string().optional().describe("Target branch (default: the repository's default branch)."),
        title: z.string().min(3),
        body: z.string().min(1),
        closes: z.array(RefArg).optional().describe("Work items this pull request completes."),
        reviewers: z.array(z.string()).optional().describe("Logins to ask for review."),
        reviewerRoles: z.array(z.enum(ROLES)).optional().describe("Ask every member of these SDLC roles (e.g. architect)."),
      },
    },
    run(async (rt, a: { branch: string; base?: string; title: string; body: string; closes?: string[]; reviewers?: string[]; reviewerRoles?: Role[] }) => {
      if (!rt.service.repo) throw new Error("No repository provider is configured.");
      const me = (await rt.service.currentUser()).login.toLowerCase();
      const logins = new Set((a.reviewers ?? []).map((r) => r.replace(/^@/, "")));
      for (const role of a.reviewerRoles ?? []) for (const p of await rt.service.roles.membersOf(role)) logins.add(p.login);
      const reviewers = [...logins].filter((l) => l.toLowerCase() !== me);
      const pr = await rt.service.repo.openPullRequest({
        branch: a.branch,
        base: a.base,
        title: a.title,
        body: a.body,
        closes: (a.closes ?? []).map((r) => rt.service.ref(r)),
        reviewers,
      });
      return { pullRequest: pr.display, url: pr.url, reviewers };
    }),
  );

  const PrArg = z.string().min(1).describe('Pull request number, e.g. "12" or "#12". In a product with several repositories, one in another of them with its repository, e.g. "my-org/shop-api#5".');

  server.registerTool(
    "kw_review_queue",
    {
      title: "Pull requests to review",
      description:
        "Open pull requests delivering work in review that wait for you: written by someone else and not yet approved by you, each with its work item.",
      inputSchema: {},
    },
    run(async (rt) =>
      (await rt.service.reviewQueue()).map((e) => ({ item: brief(e.item), pullRequest: pullRequestBrief(e.pullRequest) })),
    ),
  );

  server.registerTool(
    "kw_pull_request",
    {
      title: "Pull request",
      description:
        "A pull request: its branch and base, author, approvals, the work items it closes, its description, and pr-validate's checks against its own files (accepted work, the validation report, an independent approval).",
      inputSchema: { number: PrArg },
    },
    run(async (rt, a: { number: string }) => {
      const v = await rt.service.pullRequestView(a.number);
      return { ...pullRequestBrief(v.pullRequest), body: v.pullRequest.body ?? "", validation: v.validation };
    }),
  );

  server.registerTool(
    "kw_review_pull_request",
    {
      title: "Review pull request",
      description:
        "Leave your review on an open pull request: approve, request-changes or comment, with a summary of what was checked and found. Refused on your own pull request, and approval is refused until pr-validate's other checks pass. It never merges: merging is a person's decision.",
      inputSchema: {
        number: PrArg,
        verdict: z.enum(REVIEW_VERDICTS),
        body: z.string().min(1).describe("The review: what was checked, findings with file and line, and what must change."),
      },
    },
    run(async (rt, a: { number: string; verdict: ReviewVerdict; body: string }) => {
      const r = await rt.service.reviewPullRequest(a.number, { verdict: a.verdict, body: a.body });
      return { pullRequest: r.pullRequest.display, url: r.pullRequest.url, verdict: r.verdict, workItems: r.workItems.map((w) => w.display) };
    }),
  );

  return server;
}
