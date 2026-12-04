/**
 * Test runs (ADR-006): a tester's results for an item's manual test script, recorded as a
 * comment on the item that people read as a table and the gates read back from the JSON it
 * carries. `test-pass` needs a run, since the item last entered testing, in which every step of
 * the script passed.
 */
import { sectionBody } from "./documents.js";
import type { WorkItemComment } from "./types.js";

export const STEP_RESULTS = ["pass", "fail", "blocked"] as const;
export type StepResult = (typeof STEP_RESULTS)[number];

export interface TestStepResult {
  /** The step's number in the Manual Test Script. */
  step: number;
  result: StepResult;
  /** What the tester saw: the actual result. */
  observed: string;
  /** Links or paths to screenshots, recordings or logs. */
  evidence?: string[];
}

export interface TestRun {
  /** The tester's login (set by the service). */
  by: string | null;
  /** When it was recorded (ISO 8601, set by the service). */
  at: string;
  /** Where it was tested: "local (docker compose)", "staging", a URL. */
  environment: string;
  /** What was tested: a commit, a build or a version. */
  version?: string;
  steps: TestStepResult[];
  notes?: string;
}

const MARKER = "kworum:test-run";
const ICONS: Record<StepResult, string> = { pass: "✅ pass", fail: "❌ fail", blocked: "⛔ blocked" };

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>").trim();
const link = (e: string) => (/^https?:\/\//.test(e) ? `[${e.replace(/^https?:\/\/[^/]+/, "").split("/").pop() || e}](${e})` : `\`${e}\``);

/** How many steps passed, failed and were blocked. */
export function tally(run: Pick<TestRun, "steps">): Record<StepResult, number> {
  const out: Record<StepResult, number> = { pass: 0, fail: 0, blocked: 0 };
  for (const s of run.steps) out[s.result]++;
  return out;
}

/** The comment that records a run: a table for people, and the run as JSON for the gates. */
export function renderTestRun(run: TestRun): string {
  const t = tally(run);
  const by = run.by ? `@${run.by}` : "unknown";
  const lines = [
    `**SDLC** test run by ${by} · ${run.at}`,
    `Environment: ${run.environment}${run.version ? ` · Version: ${run.version}` : ""}`,
    `Result: ${t.pass} passed, ${t.fail} failed, ${t.blocked} blocked, of ${run.steps.length} step(s)`,
    "",
    "| Step | Result | Observed | Evidence |",
    "|---|---|---|---|",
    ...[...run.steps]
      .sort((a, b) => a.step - b.step)
      .map((s) => `| ${s.step} | ${ICONS[s.result]} | ${cell(s.observed)} | ${(s.evidence ?? []).map(link).join(", ") || "-"} |`),
  ];
  if (run.notes?.trim()) lines.push("", run.notes.trim());
  // "--" would end the HTML comment; - is the same character to JSON.
  const json = JSON.stringify({ v: 1, ...run }).replace(/--/g, "-\\u002d");
  lines.push("", `<!-- ${MARKER} ${json} -->`);
  return lines.join("\n");
}

/** The runs recorded in an item's comments, oldest first. Comments that are not runs are ignored. */
export function parseTestRuns(comments: readonly WorkItemComment[]): TestRun[] {
  const out: TestRun[] = [];
  for (const c of comments) {
    const m = new RegExp(`<!-- ${MARKER} (\\{[\\s\\S]*?\\}) -->`).exec(c.body);
    if (!m) continue;
    try {
      const raw = JSON.parse(m[1]!) as Partial<TestRun> & { v?: number };
      if (!Array.isArray(raw.steps) || typeof raw.environment !== "string") continue;
      const steps = raw.steps.filter(
        (s): s is TestStepResult => Number.isInteger(s?.step) && (STEP_RESULTS as readonly string[]).includes(s?.result) && typeof s?.observed === "string",
      );
      out.push({
        // The comment's author is who recorded it; the JSON's `by` is only what the writer claimed.
        by: c.author?.login ?? raw.by ?? null,
        at: c.at || raw.at || "",
        environment: raw.environment,
        ...(raw.version ? { version: raw.version } : {}),
        steps,
        ...(raw.notes ? { notes: raw.notes } : {}),
      });
    } catch {
      // Not ours, or edited by hand into something unreadable: not a run.
    }
  }
  return out;
}

/**
 * The step numbers of a validation report's Manual Test Script: the rows of its table whose
 * first cell is a number, or else its numbered list.
 */
export function manualTestSteps(report: string): number[] {
  const body = sectionBody(report, "Manual Test Script");
  if (body === null) return [];
  const steps = new Set<number>();
  for (const line of body.split("\n")) {
    const row = /^\s*\|\s*(\d+)\s*\|/.exec(line);
    if (row) steps.add(Number(row[1]));
  }
  if (!steps.size) {
    for (const line of body.split("\n")) {
      const item = /^\s*(\d+)[.)]\s+\S/.exec(line);
      if (item) steps.add(Number(item[1]));
    }
  }
  return [...steps].sort((a, b) => a - b);
}

/** Problems with a run before it is recorded (an empty list when it is fine). */
export function validateTestRun(run: Pick<TestRun, "environment" | "steps">): string[] {
  const problems: string[] = [];
  if (!run.environment.trim()) problems.push("Say where it was tested (environment).");
  if (!run.steps.length) problems.push("A test run needs at least one step result.");
  const seen = new Set<number>();
  for (const s of run.steps) {
    if (!Number.isInteger(s.step) || s.step < 1) problems.push(`Step "${s.step}" is not a step number.`);
    if (seen.has(s.step)) problems.push(`Step ${s.step} has more than one result.`);
    seen.add(s.step);
    if (!s.observed.trim()) problems.push(`Step ${s.step}: say what was observed (the actual result).`);
  }
  return problems;
}

/** Why a run does not pass the script (an empty list when every step passed). */
export function runShortfalls(run: Pick<TestRun, "steps">, steps: readonly number[]): string[] {
  const results = new Map(run.steps.map((s) => [s.step, s.result]));
  const missing = steps.filter((n) => !results.has(n));
  const failed = steps.filter((n) => results.get(n) === "fail");
  const blocked = steps.filter((n) => results.get(n) === "blocked");
  const out: string[] = [];
  if (missing.length) out.push(`no result for step(s) ${missing.join(", ")}`);
  if (failed.length) out.push(`step(s) ${failed.join(", ")} failed`);
  if (blocked.length) out.push(`step(s) ${blocked.join(", ")} blocked`);
  return out;
}
