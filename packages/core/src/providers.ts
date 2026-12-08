import type {
  Deployment,
  Flag,
  LinkKind,
  Person,
  PullRequestInfo,
  PullRequestRef,
  ReviewVerdict,
  SdlcEvent,
  State,
  WorkItem,
  WorkItemComment,
  WorkItemDraft,
  WorkItemPatch,
  WorkItemQuery,
  WorkItemRef,
} from "./types.js";

/**
 * Work tracking backend (GitHub issues, Azure Boards…).
 *
 * Providers store and retrieve; they never decide. Gate rules, role checks and ownership policy
 * live in the core (SdlcService). Only the core calls setState/setFlags/assign during transitions.
 */
export interface TrackerProvider {
  readonly backend: WorkItemRef["backend"];

  /** Parse a user-supplied reference ("42", "#42", "AB#42", a URL) into a ref, or null. */
  parseRef(input: string): WorkItemRef | null;

  /** Strongly consistent: reflects every completed write. */
  get(ref: WorkItemRef): Promise<WorkItem>;
  /**
   * Eventually consistent: a backend's search/list index may lag writes by seconds (GitHub's
   * filtered issue list does). Callers needing the current state of a known item use get().
   */
  query(q: WorkItemQuery): Promise<WorkItem[]>;
  create(draft: WorkItemDraft, init: { state: State; owner: Person | null }): Promise<WorkItemRef>;
  update(ref: WorkItemRef, patch: WorkItemPatch): Promise<void>;
  setState(ref: WorkItemRef, to: State): Promise<void>;
  setFlags(ref: WorkItemRef, add: Flag[], remove: Flag[]): Promise<void>;
  /** Set the single owner (null = unassigned). */
  assign(ref: WorkItemRef, person: Person | null): Promise<void>;
  comment(ref: WorkItemRef, markdown: string): Promise<void>;
  /** Comments, oldest first; with `limit`, only the most recent ones. */
  comments(ref: WorkItemRef, opts?: { limit?: number }): Promise<WorkItemComment[]>;
  /** Add a link from `from` to `to`. The provider also records the inverse where the backend has one. */
  link(from: WorkItemRef, kind: LinkKind, to: WorkItemRef): Promise<void>;
  /** State/owner/flag history, oldest first, in the order changes were made. Strongly consistent. */
  history(ref: WorkItemRef): Promise<SdlcEvent[]>;

  /** The authenticated user. */
  currentUser(): Promise<Person>;
  /** Members of a backend group reference (GitHub "@org/team", ADO "[Project]\\Group"). */
  resolveGroup(group: string): Promise<Person[]>;

  /**
   * Create the backend vocabulary the SDLC needs (labels, tags…), idempotently.
   * Returns one line per change (or per change it would make, with dryRun).
   */
  bootstrap?(opts?: { dryRun?: boolean }): Promise<string[]>;
}

export interface RepositoryInfo {
  owner: string;
  name: string;
  webUrl: string;
  cloneUrl: string;
  defaultBranch: string | null;
  private: boolean;
  /** No commits yet. */
  empty: boolean;
}

/**
 * Account-level hosting operations used when setting a repository up (`kw init` / `adopt`):
 * not tied to one repository, unlike TrackerProvider and RepoProvider.
 */
export interface HostingProvider {
  readonly backend: WorkItemRef["backend"];
  currentUser(): Promise<Person>;
  /** Accounts the user can create repositories under: their own first, then organizations. */
  accounts(): Promise<string[]>;
  /** null when it does not exist (or is not visible to the user). */
  repository(owner: string, name: string): Promise<RepositoryInfo | null>;
  createRepository(opts: { owner: string; name: string; description?: string; private: boolean }): Promise<RepositoryInfo>;
  /** People who have contributed, most active first. */
  contributors(owner: string, name: string): Promise<{ person: Person; contributions: number }[]>;
}

/** Source control backend (GitHub, Azure Repos…). */
export interface RepoProvider {
  readonly backend: PullRequestRef["backend"];
  createBranch(name: string, from?: string): Promise<void>;
  openPullRequest(pr: {
    branch: string;
    base?: string;
    title: string;
    body: string;
    closes: WorkItemRef[];
    draft?: boolean;
    /** Logins asked to review (e.g. the architect for an architecture proposal). */
    reviewers?: string[];
  }): Promise<PullRequestRef>;
  pullRequest(ref: PullRequestRef): Promise<PullRequestInfo>;
  /** Pull requests that reference or close the work item. */
  pullRequestsFor(item: WorkItemRef): Promise<PullRequestInfo[]>;
  /** Successful and other deployments to an environment, newest first. */
  deployments(q: { environment: string; limit?: number }): Promise<Deployment[]>;
  /** The commit a merged pull request's merge made on its base branch; null if it is not merged. */
  mergeCommit(pr: PullRequestRef): Promise<string | null>;
  /** Whether `head` contains `commit` (it is `commit` or a descendant of it). */
  includesCommit(commit: string, head: string): Promise<boolean>;
  /**
   * A file's content on the default branch, or null if it is not there. Stage documents count
   * as approved once they are merged, so gates read them here rather than from a working tree.
   * With `branch`, the file as it is on that branch instead (a pull request's own files).
   */
  readFile(path: string, branch?: string): Promise<string | null>;
  /** Leave a review on an open pull request as the current user. */
  submitReview(pr: PullRequestRef, review: { verdict: ReviewVerdict; body: string }): Promise<void>;
  /**
   * Put release notes into the hosted release of a tag, creating the release if there is none
   * (ADR-012). The notes go between markers (`withNotes`), so other text in it is kept. Returns
   * the release's URL. Optional: a backend without releases leaves it out, and the notes are
   * only printed.
   */
  publishReleaseNotes?(tag: string, notes: string): Promise<string | null>;
  /**
   * The line a pull request's description names a work item it delivers with, as this repository
   * writes it (`Closes #12`, or with the tracker's name when the items are in another repository).
   * Used in refusals that say what to write. Optional: without it, the refusal is generic.
   */
  closingReference?(item: WorkItemRef): string;
}
