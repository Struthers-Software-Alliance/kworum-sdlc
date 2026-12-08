/** Backend-neutral SDLC domain model. Nothing here may mention a specific backend's concepts. */

export type Backend = "github" | "azure-devops" | "memory";

/** An opaque, backend-qualified reference to a work item. Format `display` only for people. */
export interface WorkItemRef {
  backend: Backend;
  /** Backend-native id (GitHub issue number, ADO work item id), as a string. */
  id: string;
  /** Human form: "#42" (GitHub), "AB#42" (ADO). */
  display: string;
}

export const WORK_ITEM_TYPES = ["initiative", "feature", "bug", "defect", "task"] as const;
export type WorkItemType = (typeof WORK_ITEM_TYPES)[number];

export const STATES = [
  "intake",
  "ready",
  "design",
  "development",
  "review",
  "testing",
  "uat",
  "released",
  "cancelled",
] as const;
export type State = (typeof STATES)[number];

export const FLAGS = ["needs-clarification", "blocked", "uat-passed", "expedited"] as const;
export type Flag = (typeof FLAGS)[number];

export const PRIORITIES = ["critical", "high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** How bad a bug or defect is (ADR-013), beside how soon it matters (priority). */
export const SEVERITIES = ["critical", "major", "minor"] as const;
export type Severity = (typeof SEVERITIES)[number];
/** The types that carry a severity. */
export const SEVERITY_TYPES: readonly WorkItemType[] = ["bug", "defect"];

export const ROLES = ["product-owner", "architect", "engineer", "tester", "devops", "designer"] as const;
export type Role = (typeof ROLES)[number];

/**
 * How work items relate. `regression-of`: a bug that breaks what a released item delivered (its
 * inverse, `regressed-by`, is recorded on the released item).
 */
export const LINK_KINDS = ["parent", "blocks", "blocked-by", "relates", "regression-of", "regressed-by"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export interface Person {
  /** Backend login / unique name. Comparisons use this, case-insensitively. */
  login: string;
  name?: string;
  /**
   * An automation account (CI, an app), not a person. It may act for a person (a comment
   * command, ADR-011): its audit comment then names who the change is for.
   */
  bot?: boolean;
}

export interface Criterion {
  /** Stable id within the item: "AC-1", "AC-2"… */
  id: string;
  /** The full criterion text, ideally Given/When/Then. */
  text: string;
}

export interface DodItem {
  text: string;
  done: boolean;
}

export interface WorkItemLink {
  kind: LinkKind;
  ref: WorkItemRef;
}

export interface WorkItem {
  ref: WorkItemRef;
  type: WorkItemType;
  title: string;
  summary: string;
  acceptanceCriteria: Criterion[];
  definitionOfDone: DodItem[];
  state: State;
  flags: Flag[];
  /** Exactly one person owns the next step, or nobody (waiting in a queue). */
  owner: Person | null;
  priority: Priority;
  /** Bugs and defects only; absent when not set. */
  severity?: Severity;
  links: WorkItemLink[];
  /** References to documents: requirement ids (REG-13), decisions (D148), doc paths. */
  references: string[];
  /** Free-form notes section, preserved round-trip. */
  notes: string;
  url?: string;
  createdAt?: string;
  updatedAt?: string;
  /**
   * Every state the backend records, when that is not exactly one: none, or several after a hand
   * edit. Absent normally. `state` is then the first of them (or intake), and the gate check
   * repairs it.
   */
  recordedStates?: State[];
  /** Closed in the tracker itself (an issue closed by hand, say), whatever its state. */
  closed?: boolean;
  /**
   * Its body is in the work item format the SDLC tools write: created by them, even when its
   * state is not recorded yet (a backend that sets labels after creating the issue).
   */
  writtenByTools?: boolean;
}

export interface WorkItemComment {
  author: Person | null;
  body: string;
  at: string;
}

export interface WorkItemDraft {
  type: WorkItemType;
  title: string;
  summary: string;
  acceptanceCriteria?: Criterion[];
  definitionOfDone?: DodItem[];
  priority?: Priority;
  /** Bugs and defects only. */
  severity?: Severity;
  references?: string[];
  links?: WorkItemLink[];
  notes?: string;
}

/** A change to an item's fields. Its type changes only through SdlcService.retype, which checks it. */
export type WorkItemPatch = Partial<Omit<WorkItemDraft, "severity">> & {
  /** null clears it. */
  severity?: Severity | null;
};

export interface WorkItemQuery {
  states?: State[];
  flags?: Flag[];
  types?: WorkItemType[];
  /** Owner login; null = unowned items only. */
  owner?: string | null;
  /** Children of this item. */
  parent?: WorkItemRef;
  limit?: number;
}

export type SdlcEvent =
  | {
      kind: "state-changed";
      ref: WorkItemRef;
      from: State | null;
      to: State;
      actor: Person | null;
      at: string;
    }
  | {
      kind: "owner-changed";
      ref: WorkItemRef;
      owner: Person | null;
      actor: Person | null;
      at: string;
    }
  | {
      kind: "flag-changed";
      ref: WorkItemRef;
      flag: Flag;
      added: boolean;
      actor: Person | null;
      at: string;
    }
  | {
      kind: "created";
      ref: WorkItemRef;
      actor: Person | null;
      at: string;
    };

export interface PullRequestRef {
  backend: Backend;
  id: string;
  display: string;
  url?: string;
  /**
   * The repository it is in, when the product has several (ADR-014): the name it is shown with.
   * Absent: the repository this runs in.
   */
  repository?: string;
}

export interface PullRequestInfo {
  ref: PullRequestRef;
  title: string;
  state: "open" | "merged" | "closed";
  author: Person | null;
  branch: string;
  /** The branch it merges into. */
  base?: string;
  approvals: Person[];
  /** When it was merged (ISO 8601), if it was. */
  mergedAt?: string;
  /** Work items this PR closes / references. */
  workItems: WorkItemRef[];
  /** Its description, as written. */
  body?: string;
}

/** A reviewer's verdict on a pull request. */
export const REVIEW_VERDICTS = ["approve", "request-changes", "comment"] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

export interface Deployment {
  id: string;
  environment: string;
  status: "success" | "failure" | "pending" | "in_progress" | "unknown";
  sha: string;
  at: string;
  /** Where the deployed application can be reached, when the deployment says. */
  url?: string;
}
