/**
 * Where an initiative's planning stands (plan Phase 7, item 5): its steps in order, which are
 * done, which can be taken now and by whom, and the skill for each. `/kw:plan` walks them.
 * Pure: SdlcService.planStatus gathers the facts.
 */
import type { Role, State, WorkItem, WorkItemType } from "./types.js";

export const PLAN_STEPS = ["summary", "architecture", "backlog", "foundation", "infrastructure", "close"] as const;
export type PlanStepKey = (typeof PLAN_STEPS)[number];

/**
 * done; write: nothing yet, the skill writes it; review: written, on its review branch;
 * finish: merged, and its gate step is left to take; create: a reviewed plan whose items are
 * not created yet; close: everything under it is done; later: not possible yet.
 */
export type PlanStepStatus = "done" | "write" | "review" | "finish" | "create" | "close" | "later";

export interface PlanStep {
  key: PlanStepKey;
  title: string;
  status: PlanStepStatus;
  /** What to do, or why not yet, in a sentence. */
  detail: string;
  /** The skill that takes the step now (without the plugin prefix), or the transition for close. */
  skill: string | null;
  /** Who takes it. */
  roles: Role[];
  /** Not every initiative needs it (foundation, infrastructure). */
  optional: boolean;
  /** The step's document, where it applies. */
  document?: string;
  /** Whether the current user holds one of `roles`. */
  canDo: boolean;
}

export interface PlanStatus {
  initiative: { ref: string; title: string; state: State; owner: string | null; flags: string[] };
  /** The initiative's documents folder (docs/sdlc/<slug>/), or null when none is recorded. */
  folder: string | null;
  steps: PlanStep[];
  /** The first required step that can be taken now; else the first one in review; else null (done). */
  next: PlanStep | null;
  /** Work items under it, by type and whether they are finished. */
  children: { type: WorkItemType; open: number; done: number }[];
}

/** Where a document is: merged on the default branch, only on its review branch, or nowhere. */
export type DocumentWhere = "merged" | "branch" | "none";

export interface PlanFacts {
  initiative: WorkItem;
  folder: string | null;
  documents: Record<"initiative-summary" | "architecture-proposal" | "infrastructure-request" | "backlog-plan" | "foundation-plan", DocumentWhere>;
  children: Pick<WorkItem, "type" | "state">[];
  terminal: (s: State) => boolean;
  roles: readonly Role[];
}

/** A step's review branch, as the planning skills name them. */
export const reviewBranch = (folder: string, step: "summary" | "architecture" | "infrastructure" | "foundation" | "backlog") =>
  `docs/${folder.replace(/\/$/, "").split("/").pop()}-${step}`;

export function planStatus(f: PlanFacts): PlanStatus {
  const i = f.initiative;
  const past = (s: State) => STAGE.indexOf(i.state) > STAGE.indexOf(s);
  const doc = (kind: keyof PlanFacts["documents"]) => (f.folder ? `${f.folder}${kind}.md` : undefined);
  const of = (types: WorkItemType[]) => f.children.filter((c) => types.includes(c.type));
  const step = (s: Omit<PlanStep, "canDo">): PlanStep => ({ ...s, canDo: s.roles.some((r) => f.roles.includes(r)) });
  const written = (where: DocumentWhere, what: string, branch: string): { status: PlanStepStatus; detail: string } | null =>
    where === "branch" ? { status: "review", detail: `${what} is in review on \`${branch}\`: when its pull request is approved and merged, come back to finish the step.` } : null;
  const folder = f.folder ?? "docs/sdlc/<slug>/";

  // 1. Initiative Summary (intake → design).
  const summary = (() => {
    const base = { key: "summary" as const, title: "Initiative Summary", skill: "plan-initiative", roles: ["product-owner"] as Role[], optional: false, document: doc("initiative-summary") };
    if (i.state !== "intake") return step({ ...base, skill: null, status: "done", detail: "Complete: the architecture can be proposed." });
    if (i.flags.includes("needs-clarification")) {
      return step({ ...base, status: "write", detail: "Sent back from design with questions (see the item's comments): revise the summary." });
    }
    if (f.documents["initiative-summary"] === "merged") return step({ ...base, status: "finish", detail: "Merged: finish the step (`summary-complete`), which hands it to the architect." });
    return step({ ...base, ...(written(f.documents["initiative-summary"], "The summary", reviewBranch(folder, "summary")) ?? { status: "write", detail: "Turn the notes, specs and conversations into the Initiative Summary." }) });
  })();

  // 2. Architecture Proposal (design → development).
  const architecture = (() => {
    const base = { key: "architecture" as const, title: "Architecture Proposal", skill: "propose-architecture", roles: ["architect", "engineer"] as Role[], optional: false, document: doc("architecture-proposal") };
    if (past("design")) return step({ ...base, skill: null, status: "done", detail: "Approved: work under the initiative can start." });
    if (i.state !== "design") return step({ ...base, skill: null, status: "later", detail: "After the Initiative Summary is complete." });
    if (f.documents["architecture-proposal"] === "merged") {
      return step({ ...base, roles: ["architect"], status: "finish", detail: "Merged: the architect approves it (`approve-architecture`), so work can start." });
    }
    return step({ ...base, ...(written(f.documents["architecture-proposal"], "The proposal", reviewBranch(folder, "architecture")) ?? { status: "write", detail: "Propose the architecture: in an existing codebase, only the new decisions." }) });
  })();

  // 3. Backlog: features and bugs, from the summary (once it is complete).
  const backlog = (() => {
    const items = of(["feature", "bug"]);
    const base = { key: "backlog" as const, title: "Backlog", skill: "derive-backlog", roles: ["product-owner"] as Role[], optional: false, document: doc("backlog-plan") };
    if (items.length) return step({ ...base, skill: null, status: "done", detail: `${items.length} feature(s) and bug(s) created.` });
    if (i.state === "intake") return step({ ...base, skill: null, status: "later", detail: "After the Initiative Summary is complete." });
    if (f.documents["backlog-plan"] !== "none") {
      return step({ ...base, skill: "create-backlog", status: "create", detail: `The backlog plan is written${f.documents["backlog-plan"] === "branch" ? ` (in review on \`${reviewBranch(folder, "backlog")}\`)` : ""}: once it is approved, create its items.` });
    }
    return step({ ...base, status: "write", detail: "Break the summary into features with acceptance criteria, as a plan to review." });
  })();

  // 4. Foundation tasks (optional): once the architecture is approved.
  const foundation = (() => {
    const tasks = of(["task"]);
    const base = { key: "foundation" as const, title: "Foundation tasks", skill: "derive-foundation-tasks", roles: ["engineer"] as Role[], optional: true, document: doc("foundation-plan") };
    if (tasks.length) return step({ ...base, skill: null, status: "done", detail: `${tasks.length} task(s) created.` });
    if (!past("design")) return step({ ...base, skill: null, status: "later", detail: "After the architecture is approved. For a new codebase or service: scaffold, CI, test harness, deploy pipeline." });
    if (f.documents["foundation-plan"] !== "none") {
      return step({ ...base, skill: "create-backlog", status: "create", detail: "The foundation plan is written: once it is approved, create its tasks." });
    }
    return step({ ...base, status: "write", detail: "For a new codebase or service: plan the groundwork tasks. An existing codebase can skip this." });
  })();

  // 5. Infrastructure Request (optional): once the architecture is approved.
  const infrastructure = (() => {
    const base = { key: "infrastructure" as const, title: "Infrastructure Request", skill: "request-infrastructure", roles: ["engineer", "architect"] as Role[], optional: true, document: doc("infrastructure-request") };
    if (f.documents["infrastructure-request"] === "merged") return step({ ...base, skill: null, status: "done", detail: "Merged: DevOps has it." });
    if (!past("design")) return step({ ...base, skill: null, status: "later", detail: "After the architecture is approved, if it needs new environments or services." });
    return step({ ...base, ...(written(f.documents["infrastructure-request"], "The request", reviewBranch(folder, "infrastructure")) ?? { status: "write", detail: "If it needs new environments, data stores or services: request them from DevOps." }) });
  })();

  // 6. Close: once everything under it is finished.
  const close = (() => {
    const base = { key: "close" as const, title: "Close the initiative", skill: "complete", roles: ["product-owner"] as Role[], optional: false };
    if (f.terminal(i.state)) return step({ ...base, skill: null, status: "done", detail: `It is ${i.state}.` });
    const open = f.children.filter((c) => !f.terminal(c.state)).length;
    if (i.state === "development" && f.children.length && !open) return step({ ...base, status: "close", detail: "Every item under it is finished: close it (`complete`)." });
    return step({ ...base, skill: null, status: "later", detail: f.children.length ? `${f.children.length - open} of ${f.children.length} item(s) under it finished.` : "When the work under it is done." });
  })();

  const steps = [summary, architecture, backlog, foundation, infrastructure, close];
  const actionable: PlanStepStatus[] = ["write", "finish", "create", "close"];
  const next = steps.find((s) => !s.optional && actionable.includes(s.status)) ?? steps.find((s) => !s.optional && s.status === "review") ?? null;
  const types = [...new Set(f.children.map((c) => c.type))];
  return {
    initiative: { ref: i.ref.display, title: i.title, state: i.state, owner: i.owner?.login ?? null, flags: i.flags },
    folder: f.folder,
    steps,
    next,
    children: types.map((type) => ({
      type,
      open: f.children.filter((c) => c.type === type && !f.terminal(c.state)).length,
      done: f.children.filter((c) => c.type === type && f.terminal(c.state)).length,
    })),
  };
}

const STAGE: readonly State[] = ["intake", "design", "development", "released"];

/** The plan as markdown: one line per step, the next marked. */
export function renderPlanStatus(p: PlanStatus): string {
  const mark: Record<PlanStepStatus, string> = { done: "✓", write: "→", review: "…", finish: "→", create: "→", close: "→", later: "·" };
  const lines = [`${p.initiative.ref} ${p.initiative.title} (\`${p.initiative.state}\`)`, ""];
  for (const s of p.steps) {
    const who = s.status === "done" || s.status === "later" ? "" : ` (${s.roles.join(" or ")}${s.skill ? `: ${s.key === "close" ? `kw transition ${p.initiative.ref} complete` : `/kw:${s.skill}`}` : ""})`;
    lines.push(`${mark[s.status]} ${s.title}${s.optional ? " (optional)" : ""}: ${s.detail}${who}`);
  }
  lines.push("", p.next ? `Next: ${p.next.title}.` : "Planning is finished.");
  return lines.join("\n");
}
