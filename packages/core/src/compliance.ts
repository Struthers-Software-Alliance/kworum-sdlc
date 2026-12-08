/**
 * The compliance export (`kw audit`): every change released in a period, traced to its
 * requirement, the people who approved each step, its pull requests and their reviews, its test
 * runs and its validation report, with the exceptions a reviewer should look at first. Pure:
 * SdlcService.audit reads the records; this traces and renders them.
 *
 * The trail is the tracker's history (who changed the state, and when). The SDLC's audit comment
 * on each step adds the rule that moved it, whether automation did, and the separation-of-duties
 * warnings the gates recorded.
 */
import type { DocumentSchemas } from "./config.js";
import { lintDocument } from "./documents.js";
import { parseTestRuns, tally } from "./testing.js";
import type { PullRequestInfo, SdlcEvent, State, WorkItem, WorkItemComment, WorkItemType } from "./types.js";

export interface TraceInput {
  item: WorkItem;
  /** Its history, with changes an automation account made for a person credited to them. */
  history: readonly SdlcEvent[];
  comments: readonly WorkItemComment[];
  pullRequests: readonly PullRequestInfo[];
  /** The validation report's path (null: none linked) and its text on the default branch (null: not there). */
  report: { path: string | null; text: string | null };
  parent?: { ref: string; title: string } | null;
}

/** Who did a step, and when; `rule` is the transition that moved it, from its audit comment. */
export interface TraceStep {
  by: string | null;
  at: string;
  rule?: string;
  /** Automation did it (a rule with `system: true`, or a lane). */
  automated?: boolean;
}

export interface TracedChange {
  ref: string;
  url?: string;
  type: WorkItemType;
  title: string;
  /** The version it was released in, as the release recorded it. */
  version: string | null;
  releasedAt: string;
  parent: { ref: string; title: string } | null;
  /** The requirement: its acceptance criteria (or Definition of Done) and references. */
  requirement: { criteria: string[]; references: string[] };
  created: TraceStep | null;
  ready: TraceStep | null;
  accepted: TraceStep | null;
  pullRequests: { ref: string; url?: string; author: string | null; approvedBy: string[]; state: PullRequestInfo["state"]; mergedAt?: string }[];
  validationReport: { path: string | null; status: "complete" | "incomplete" | "missing" | "not linked"; problems: string[] };
  testRuns: { by: string | null; at: string; environment: string; version?: string; pass: number; fail: number; blocked: number }[];
  /** Out of testing (to UAT). */
  tested: TraceStep | null;
  /** UAT passed (the `uat-passed` flag). */
  uat: TraceStep | null;
  /** Bugs since reported as regressions of it. */
  regressions: string[];
  exceptions: string[];
}

export interface ComplianceReport {
  /** The period, YYYY-MM-DD, both days included. */
  from: string;
  to: string;
  generatedAt: string;
  entries: TracedChange[];
}

const RELEASE = /<!-- kworum:release (.+?) -->/;
const AUDIT = /^\*\*SDLC\*\* `([a-z0-9-]+)`: `([a-z-]+)`(?: → `([a-z-]+)`)? by (@[A-Za-z0-9][\w.-]*|automation|unknown)/;
/** An audit comment follows the change it records within this long; clocks may differ by a minute. */
const WINDOW_MS = 10 * 60_000;
const SKEW_MS = 60_000;

interface Recorded {
  rule: string;
  to: State;
  by: string | null;
  automated: boolean;
  at: number;
  warnings: string[];
}

function recorded(comments: readonly WorkItemComment[]): Recorded[] {
  return comments.flatMap((c) => {
    const m = AUDIT.exec(c.body.trimStart());
    if (!m) return [];
    const by = m[4]!;
    const warnings = c.body
      .split("\n")
      .filter((l) => l.startsWith("⚠️"))
      .map((l) => l.replace(/^⚠️\s*/, "").trim());
    return [{ rule: m[1]!, to: (m[3] ?? m[2]) as State, by: by.startsWith("@") ? by.slice(1) : null, automated: by === "automation", at: Date.parse(c.at), warnings }];
  });
}

const login = (p: { login: string } | null | undefined) => p?.login ?? null;
const day = (iso: string) => iso.slice(0, 10);

/** Trace one released item. */
export function traceChange(input: TraceInput, documents: DocumentSchemas): TracedChange {
  const { item, history } = input;
  const audits = recorded(input.comments);
  const step = (e: SdlcEvent | undefined, to: State): TraceStep | null => {
    if (!e) return null;
    const at = Date.parse(e.at);
    const a = audits.find((x) => x.to === to && x.at >= at - SKEW_MS && x.at <= at + WINDOW_MS);
    if (!a) return { by: login(e.actor), at: e.at };
    return { by: a.automated ? null : (a.by ?? login(e.actor)), at: e.at, rule: a.rule, ...(a.automated ? { automated: true } : {}) };
  };
  const changes = history.filter((e): e is Extract<SdlcEvent, { kind: "state-changed" }> => e.kind === "state-changed");
  const last = <T>(xs: readonly T[], f: (x: T) => boolean) => [...xs].reverse().find(f);
  const released = last(changes, (e) => e.to === "released");
  const enteredDevelopment = last(changes, (e) => e.to === "development");
  const created = history.find((e) => e.kind === "created");
  const leftTesting = last(changes, (e) => e.from === "testing" && e.to === "uat");
  const enteredTesting = leftTesting ? last(changes.filter((e) => Date.parse(e.at) <= Date.parse(leftTesting.at)), (e) => e.to === "testing") : undefined;
  const uatFlag = last(history, (e) => e.kind === "flag-changed" && e.flag === "uat-passed" && e.added);

  const runs = parseTestRuns(input.comments).map((r) => ({ by: r.by, at: r.at, environment: r.environment, ...(r.version ? { version: r.version } : {}), ...tally(r) }));
  const prs = input.pullRequests.map((p) => ({
    ref: p.ref.display,
    ...(p.ref.url ? { url: p.ref.url } : {}),
    author: login(p.author),
    approvedBy: p.approvals.map((a) => a.login),
    state: p.state,
    ...(p.mergedAt ? { mergedAt: p.mergedAt } : {}),
  }));

  const report: TracedChange["validationReport"] = !input.report.path
    ? { path: null, status: "not linked", problems: [] }
    : input.report.text === null
      ? { path: input.report.path, status: "missing", problems: [] }
      : (() => {
          const lint = lintDocument(input.report.text, "validation-report", documents);
          return { path: input.report.path, status: lint.ok ? "complete" : "incomplete", problems: lint.errors };
        })();

  const entry: TracedChange = {
    ref: item.ref.display,
    ...(item.url ? { url: item.url } : {}),
    type: item.type,
    title: item.title,
    version: last(input.comments, (c) => RELEASE.test(c.body))?.body.match(RELEASE)?.[1] ?? null,
    releasedAt: released?.at ?? item.updatedAt ?? "",
    parent: input.parent ?? null,
    requirement: {
      criteria: item.acceptanceCriteria.length ? item.acceptanceCriteria.map((c) => `${c.id}: ${c.text}`) : item.definitionOfDone.map((d) => d.text),
      references: item.references,
    },
    created: created ? { by: login(created.actor), at: created.at } : null,
    ready: step(last(changes, (e) => e.to === "ready"), "ready"),
    accepted: step(enteredDevelopment, "development"),
    pullRequests: prs,
    validationReport: report,
    testRuns: runs,
    tested: step(leftTesting, "uat"),
    uat: step(uatFlag, "uat"),
    regressions: item.links.filter((l) => l.kind === "regressed-by").map((l) => l.ref.display),
    exceptions: [],
  };

  // What a reviewer should look at: controls that did not hold, and what the gates warned about.
  const ex = entry.exceptions;
  const merged = input.pullRequests.filter((p) => p.state === "merged");
  if (!merged.length) ex.push("No merged pull request delivered it.");
  for (const p of merged) {
    if (!p.approvals.some((a) => a.login.toLowerCase() !== p.author?.login.toLowerCase())) {
      ex.push(`${p.ref.display} was merged without an approval from someone other than its author.`);
    }
  }
  if (report.status === "not linked") ex.push("No validation report is linked to it.");
  if (report.status === "missing") ex.push(`Its validation report (${report.path}) is not on the default branch.`);
  if (report.status === "incomplete") ex.push(`Its validation report (${report.path}) is incomplete: ${report.problems.join(" ")}`);
  if (entry.tested && !entry.tested.automated && enteredTesting) {
    const from = Date.parse(enteredTesting.at);
    const to = Date.parse(entry.tested.at) + SKEW_MS;
    const lastRun = last(runs, (r) => Date.parse(r.at) >= from && Date.parse(r.at) <= to);
    if (!lastRun) ex.push("It passed testing with no test run recorded.");
    else if (lastRun.fail || lastRun.blocked) ex.push(`It passed testing after a test run with ${lastRun.fail} failed and ${lastRun.blocked} blocked step(s).`);
  }
  if (item.flags.includes("expedited")) ex.push("Expedited: it went from its merge to UAT without testing or UAT by a person.");
  for (const a of audits) for (const w of a.warnings) ex.push(`\`${a.rule}\`${a.by ? ` by @${a.by}` : ""}: ${w}`);
  return entry;
}

const who = (s: TraceStep) => (s.automated ? "automation" : s.by ? `@${s.by}` : "someone unrecorded");
/** "by @bob on 2026-11-03 (`accept`)" */
const by = (s: TraceStep) => `by ${who(s)} on ${day(s.at)}${s.rule ? ` (\`${s.rule}\`)` : ""}`;
const stepText = (s: TraceStep | null, what: string) => (s ? `${what} ${by(s)}` : null);

/** The export as markdown: a summary, the exceptions, then each change's trail. */
export function renderCompliance(a: ComplianceReport): string {
  const versions = [...new Set(a.entries.map((e) => e.version).filter((v): v is string => !!v))];
  const withExceptions = a.entries.filter((e) => e.exceptions.length);
  const out = [
    `# Compliance audit: ${a.from} to ${a.to}`,
    "",
    `Every change released in the period, traced to its requirement, its approvals, its test runs and its validation report, from the tracker's records. Generated ${day(a.generatedAt)}.`,
    "",
    a.entries.length
      ? `${a.entries.length} change${a.entries.length === 1 ? "" : "s"} released${versions.length ? ` in ${versions.join(", ")}` : ""}; ${withExceptions.length} with exceptions.`
      : "No change was released in the period.",
  ];
  if (!a.entries.length) return out.join("\n");

  out.push("", "## Exceptions", "");
  if (!withExceptions.length) out.push("None: every change passed through each control.");
  for (const e of withExceptions) for (const x of e.exceptions) out.push(`- ${e.ref} ${e.title}: ${x}`);

  out.push("", "## Changes");
  for (const e of a.entries) {
    const link = e.url ? `[${e.ref}](${e.url})` : e.ref;
    out.push("", `### ${link} ${e.title}`, "", [e.type, `released${e.version ? ` in ${e.version}` : ""} on ${day(e.releasedAt)}`, e.parent ? `under ${e.parent.ref} ${e.parent.title}` : null].filter(Boolean).join(" · "), "");
    const requirement = [e.created ? `created by ${e.created.by ? `@${e.created.by}` : "someone unrecorded"} on ${day(e.created.at)}` : null, stepText(e.ready, "marked ready")].filter(Boolean).join("; ");
    out.push(`- **Requirement:** ${requirement || "no record of its creation"}.`);
    for (const c of e.requirement.criteria) out.push(`  - ${c}`);
    if (e.requirement.references.length) out.push(`  - References: ${e.requirement.references.join(", ")}`);
    out.push(`- **Accepted:** ${e.accepted ? by(e.accepted) : "no record"}.`);
    for (const p of e.pullRequests) {
      const pr = p.url ? `[${p.ref}](${p.url})` : p.ref;
      const state = p.state === "merged" ? `merged${p.mergedAt ? ` ${day(p.mergedAt)}` : ""}` : p.state;
      out.push(`- **Change:** ${pr} by ${p.author ? `@${p.author}` : "unknown"}, approved by ${p.approvedBy.map((l) => `@${l}`).join(", ") || "nobody"}, ${state}.`);
    }
    if (!e.pullRequests.length) out.push("- **Change:** no pull request.");
    const r = e.validationReport;
    out.push(`- **Validation report:** ${r.path ? `\`${r.path}\`, ${r.status}` : "none linked"}.`);
    const runs = e.testRuns.map((t) => `${day(t.at)} by ${t.by ? `@${t.by}` : "unknown"} on ${t.environment}${t.version ? ` @ ${t.version}` : ""}: ${t.pass} passed, ${t.fail} failed, ${t.blocked} blocked`);
    out.push(`- **Testing:** ${[runs.length ? `${runs.length} run${runs.length === 1 ? "" : "s"} (${runs.join("; ")})` : "no test runs", stepText(e.tested, "passed")].filter(Boolean).join("; ")}.`);
    out.push(`- **UAT:** ${stepText(e.uat, "passed") ?? "no record"}.`);
    if (e.regressions.length) out.push(`- **Regressions reported since:** ${e.regressions.join(", ")}.`);
    if (e.exceptions.length) out.push(`- **Exceptions:** ${e.exceptions.length} (above).`);
  }
  return out.join("\n");
}
