#!/usr/bin/env node
/**
 * kw CLI: the same SdlcService the MCP server uses, for people, hooks and CI.
 * Exit codes: 0 ok, 1 refused/failed check, 2 usage or configuration error.
 */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { GATE_CHECK_MODES, KWORUM_VERSION, LINK_KINDS, REVIEW_VERDICTS, SdlcError, STANDARDS_DOMAINS, STATES, renderDashboard, renderForecasts, renderCompliance, renderPlanStatus, renderPullRequestValidation, runShortfalls, tally, type GateCheckMode, type LinkKind, type ReviewVerdict, type State, type WorkItem } from "@kworum-sdlc/core";
import { DIGEST_WEBHOOK_ENV, createBacklogFromFile, exportDashboard, exportRoadmapFile, loadRuntime, preToolUseHook, projectDir, runDigest, syncProjectBoard } from "@kworum-sdlc/runtime";

const USAGE = `kw <command> [options]

Get started
  install [--check] [--source owner/repo]
                                       check Node, git and the GitHub CLI, then install or update the
                                       kw CLI and the Claude Code plugin to the latest release
                                       (--check: only say what would change; exit 1 on a problem)
  demo [dir]                           a folder (default kworum-demo) to try the whole lifecycle in,
                                       on the memory backend, seeded with six weeks of a team's work
  demo merge <number>                  in a demo: merge a pull request once pr-validate passes, as
                                       the hosting service would (review → testing)

Set up a repository
  init [dir]                           new repository: prompts, files, hosted repo, labels
  adopt [dir]                          existing repository: detects, writes files on a branch, opens a PR
      --dry-run                        show the plan only
      --answers <file.yml>             pre-filled answers;  --yes  accept them without prompting
      --force                          regenerate the SDLC files of an adopted repository
      --extends <home>                 a code repository of a product built in several: its work items,
                                       roles and rules are the home's (github:<owner>/<repo>)
  doctor [--offline]                   check this repository's setup and say how to fix each problem
                                       (exit 1 on a problem); --offline skips the tracker and standards

Work with items

  whoami                               current user and SDLC roles
  get <ref>                            a work item, its gate and the transitions open to you
  list [--state s,..] [--type t,..] [--owner login|me|none]
  history <ref>                        state/owner/flag changes
  next                                 what you can do now: your roles' queues, then your own items
  plan [<ref>]                         where an initiative's planning stands, step by step, and the next
                                       step (without a ref: every open initiative)
  queue <transition> [--state s,..]    items waiting for a transition, most urgent first
                                       (accept: the engineers' queue of ready work)
  standards <architecture|devops>      the organization's standards the planning documents follow
                                       (standards.<domain> in the config, or the Kworum defaults)
  dashboard [--days n]                 flow and quality over the last n days (default 30): work in
                                       progress, what needs attention, stage times, cycle time,
                                       test pass rate, escape rate, forecasts
  forecast [<ref>] [--weeks n]         when each open initiative (or the one given) will be done, from
                                       the items finished each week over the last n weeks (default 12)
  test-runs <ref>                      the test runs recorded on an item, against its manual test script
  review                               pull requests waiting for your review
  review <number>                      a pull request and pr-validate's checks against its own files;
                                       <repo>#<number> for one in another of the product's repositories
  review <number> <approve|request-changes|comment> --comment text
                                       leave your review (never on your own; approve once it validates)
  check <ref> <transition> [--comment text] [--system]
                                       would the transition be allowed? (exit 1 if not)
  transition <ref> <transition> [--comment text] [--system] [--committed YYYY-MM-DD]
                                       --committed: on accept, the date the work will be done by
  transition --all <transition> [--comment text] [--dry-run]
                                       do it for every item in its queue (batched UAT: --all uat-pass);
                                       each goes through the gates, and those refused are listed
  block <ref> --comment <why>          flag it blocked by hand, saying what blocks it
  retype <ref> <bug|feature>           swap a feature and a bug before work starts
  link <ref> <kind> <ref>              link two items (parent, blocks, blocked-by, relates, regression-of:
                                       a bug to the released item whose behaviour it breaks)
  unblock <ref> [--comment text]       clear a blocked flag set by hand (not one an open defect holds)
  commit <ref> <YYYY-MM-DD> [--comment why]
                                       commit to a date an accepted item will be done by, or move
                                       it (moving needs --comment)
  lint <file> --type <document-type>   check a stage document's required sections
  backlog <plan.md> [--dry-run] [--mark-ready] [--initiative ref]
                                       create a reviewed backlog plan's items under its initiative
  bootstrap [--dry-run]                create the SDLC vocabulary (labels…) in the tracker

Automation (CI and hooks)

  sync [--pr <number>]                 apply what merged pull requests trigger (review → testing);
                                       without --pr, sweep every item waiting on a merge
  deployed [--environment <name> --sha <commit> [--url <url>]]
                                       a successful deployment: to the test environment, note where
                                       to test on each item it includes; to production, release them
                                       (uat → released once UAT passed); without options, apply the
                                       latest successful deployment to each environment (a sweep)
  release <version> [--dry-run] [--comment text]
                                       release every item whose UAT passed, in that version, and print
                                       the release notes (release.trigger: manual; release.roles)
  release-notes <version>              the notes of a released version: its features, bug fixes and
                                       other changes
  audit --from <YYYY-MM-DD> [--to <YYYY-MM-DD>]
                                       the compliance export: every change released in the period
                                       (to today by default), traced to its requirement, approvals,
                                       test runs and validation report, exceptions first
  tagged --tag <tag> --sha <commit>    a pushed tag (release.trigger: tag): release the items the
                                       tagged commit includes, and write the notes into its release
  export roadmap [--check] [--if-configured]
                                       update the roadmap file (exports.roadmap in the config);
                                       --check: exit 1 if it is out of date, change nothing;
                                       --if-configured: do nothing (exit 0) if none is configured
  export dashboard [--if-configured]   the dashboard as exports.dashboard keeps it (its branch, file
                                       and period); the daily sweep pushes it to that branch
  gate-check [<ref>] [--mode report|revert] [--grace <seconds>]
                                       is each item in the state its audit trail gives? Reports or
                                       restores a state changed without the SDLC tools
                                       (policy.gateCheck); without <ref>, every item
  nudge [--dry-run]                    remind the owner (or the people who can move it on) of each
                                       item that waited too long, stayed blocked, or passed its
                                       committed date (policy.nudges; none if it is not set)
  digest [--dry-run]                   each person's queues and stale work, posted to the team's chat
                                       (policy.digest; the webhook URL in KWORUM_DIGEST_WEBHOOK)
  project sync [<ref>] [--dry-run] [--if-configured]
                                       bring the GitHub project board (tracker.github.project) in line
                                       with the items' state and priority, adding open items; a token
                                       that can use Projects in KWORUM_PROJECT_TOKEN (or gh's sign-in)
  pr-validate <number>                does the pull request deliver accepted work, with its validation
                                       report (read from the working tree: its checkout), approved by
                                       someone other than its author? (exit 1 if not)
  hook pre-tool-use                    Claude Code hook: the gate guard, reading the event on stdin
  triage [<ref>] [--dry-run] [--days n] [--all]
                                       issues filed outside the tools: record them in intake, turn form
                                       answers into criteria, ask for what is missing, name likely
                                       duplicates; without <ref>, those of the last 7 days (--all: every open one)
  command <ref> --by <login>           run the comment command on stdin ("/kw accept", "/kw help", …) as
                                       the person who wrote it, answering on the item (ADR-011)

Other

  rules                                list transitions
  version                              the Kworum SDLC version (also --version)

  --json                               machine-readable output
  --cwd <dir>                          target repo (default: current directory)`;

async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      state: { type: "string" },
      type: { type: "string" },
      owner: { type: "string" },
      comment: { type: "string" },
      system: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      yes: { type: "boolean", short: "y", default: false },
      force: { type: "boolean", default: false },
      answers: { type: "string" },
      extends: { type: "string" },
      json: { type: "boolean", default: false },
      cwd: { type: "string" },
      "mark-ready": { type: "boolean", default: false },
      initiative: { type: "string" },
      pr: { type: "string" },
      check: { type: "boolean", default: false },
      "if-configured": { type: "boolean", default: false },
      mode: { type: "string" },
      days: { type: "string" },
      weeks: { type: "string" },
      grace: { type: "string" },
      environment: { type: "string" },
      committed: { type: "string" },
      sha: { type: "string" },
      tag: { type: "string" },
      url: { type: "string" },
      offline: { type: "boolean", default: false },
      source: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      by: { type: "string" },
      all: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
  const [command, ...args] = positionals;
  if (values.version || command === "version") {
    console.log(KWORUM_VERSION);
    return 0;
  }
  if (!command || values.help) {
    console.log(USAGE);
    return command ? 0 : 2;
  }

  const out = (human: string, data: unknown) => console.log(values.json ? JSON.stringify(data, null, 2) : human);
  const need = (n: number, what: string) => {
    if (args.length < n) throw new UsageError(`Usage: kw ${command} ${what}`);
  };

  // setup runs before a repository has an SDLC configuration
  if (command === "init" || command === "adopt") {
    const { runSetup } = await import("./setup-command.js");
    return runSetup(command, args[0], { dryRun: values["dry-run"], yes: values.yes, force: values.force, answers: values.answers, ...(values.extends ? { extends: values.extends } : {}) });
  }

  // The hook must never fail the tool call: it prints a decision or nothing, and exits 0.
  if (command === "hook") {
    if (args[0] !== "pre-tool-use") throw new UsageError("Usage: kw hook pre-tool-use");
    const result = await preToolUseHook(JSON.parse((await readStdin()) || "{}"));
    if (result) console.log(JSON.stringify(result));
    return 0;
  }

  // install and demo run before a repository has an SDLC configuration (demo merge, in a demo)
  if (command === "install") {
    const { install, formatChecks } = await import("@kworum-sdlc/setup");
    const checks = await install({ check: values.check, ...(values.source ? { source: values.source } : {}) });
    out(formatChecks(checks), checks);
    return checks.some((c) => c.status === "fail") ? 1 : 0;
  }
  if (command === "demo") {
    const { createDemo, mergeDemoPullRequest } = await import("@kworum-sdlc/setup");
    if (args[0] === "merge") {
      need(2, "merge <pull request number>");
      const r = await mergeDemoPullRequest(await loadRuntime(values.cwd ? { cwd: values.cwd } : {}), args[1]!);
      const rows = r.results.map((x) => `  ${x.ref.display}: ${x.action}${x.transition ? ` ${x.transition}` : ""}${x.state ? ` → ${x.state}` : ""}${x.owner !== undefined ? `, owner ${x.owner ?? "unassigned"}` : ""}${x.reason ? `: ${x.reason}` : ""}`);
      out([`${r.pullRequest} merged${r.branch ? ` (${r.branch} into the default branch)` : ""}.`, ...rows].join("\n"), r);
      return 0;
    }
    const r = await createDemo({ dir: args[0] ?? "kworum-demo" });
    out([r.guide, ...(r.git ? [] : ["", "git was not found, so the folder is not a git repository: install git to build items in it."])].join("\n"), r);
    return 0;
  }

  // doctor must work when the config does not
  if (command === "doctor") {
    const { doctor, formatChecks } = await import("@kworum-sdlc/setup");
    const checks = await doctor({ cwd: values.cwd ?? projectDir(), offline: values.offline });
    out(formatChecks(checks), checks);
    return checks.some((c) => c.status === "fail") ? 1 : 0;
  }

  // lint needs no tracker
  if (command === "lint") {
    need(1, "<file> --type <document-type>");
    if (!values.type) throw new UsageError("lint needs --type");
    const { loadDocumentSchemas, lintDocument } = await import("@kworum-sdlc/core");
    const result = lintDocument(readFileSync(args[0]!, "utf8"), values.type, loadDocumentSchemas());
    const lines = [result.ok ? `OK: ${args[0]} is a valid ${values.type}` : `FAIL: ${args[0]}`];
    for (const e of result.errors) lines.push(`  error: ${e}`);
    for (const s of result.openItems) lines.push(`  open (TBD): ${s}`);
    out(lines.join("\n"), result);
    return result.ok ? 0 : 1;
  }

  // A comment command runs as the person who wrote it (ADR-011), not as the signed-in account.
  const actingAs = command === "command" ? values.by : undefined;
  if (command === "command" && !actingAs) throw new UsageError("Usage: kw command <ref> --by <login>   (the comment on stdin)");
  const rt = await loadRuntime({ ...(values.cwd ? { cwd: values.cwd } : {}), ...(actingAs ? { actingAs } : {}) });
  const { service } = rt;
  const act = { comment: values.comment, system: values.system, ...(values.committed ? { committedDate: values.committed } : {}) };

  switch (command) {
    case "whoami": {
      const me = await service.whoami();
      out(`${me.person.login}: ${me.roles.join(", ") || "no SDLC roles"}`, me);
      return 0;
    }
    case "get": {
      need(1, "<ref>");
      const v = await service.view(args[0]!);
      const lines = [formatItem(v.item, v.gate), "", "Transitions:"];
      for (const t of v.transitions) {
        lines.push(`  ${t.allowed ? "✓" : "✗"} ${t.transition} → ${t.to}`);
        for (const r of t.reasons) lines.push(`      ${r}`);
        for (const w of t.warnings) lines.push(`      ⚠ ${w}`);
      }
      out(lines.join("\n"), v);
      return 0;
    }
    case "list": {
      const states = values.state?.split(",").map((s) => s.trim()) as State[] | undefined;
      for (const s of states ?? []) if (!(STATES as readonly string[]).includes(s)) throw new UsageError(`Unknown state ${s}`);
      let owner: string | null | undefined = values.owner;
      if (owner === "none") owner = null;
      else if (owner === "me") owner = (await service.currentUser()).login;
      const items = await service.query({
        states,
        types: values.type?.split(",").map((t) => t.trim()) as WorkItem["type"][] | undefined,
        owner,
      });
      out(items.map((i) => `${i.ref.display.padEnd(6)} ${i.state.padEnd(12)} ${i.type.padEnd(10)} ${(i.owner?.login ?? "-").padEnd(16)} ${i.title}`).join("\n") || "(none)", items);
      return 0;
    }
    case "history": {
      need(1, "<ref>");
      const h = await service.history(args[0]!);
      out(
        h
          .map((e) => {
            const who = e.actor?.login ?? "?";
            switch (e.kind) {
              case "created": return `${e.at}  created by ${who}`;
              case "state-changed": return `${e.at}  ${e.from ?? "∅"} → ${e.to} by ${who}`;
              case "owner-changed": return `${e.at}  owner → ${e.owner?.login ?? "none"} by ${who}`;
              case "flag-changed": return `${e.at}  ${e.added ? "+" : "-"}${e.flag} by ${who}`;
            }
          })
          .join("\n"),
        h,
      );
      return 0;
    }
    case "next": {
      const v = await service.next();
      const row = (i: { ref: { display: string }; priority: string; type: string; state: string; title: string }) =>
        `${i.ref.display.padEnd(6)} ${i.priority.padEnd(8)} ${i.type.padEnd(8)} ${i.state.padEnd(12)} ${i.title}`;
      const lines = [`${v.person.login} (${v.roles.join(", ") || "no SDLC roles"})`];
      for (const q of v.queues) {
        lines.push("", `${q.label} (${q.transition})`);
        for (const e of q.entries) {
          lines.push(`  ${e.evaluation.allowed ? "✓" : "✗"} ${row(e.item)}`, ...e.evaluation.reasons.map((r) => `        ${r}`));
        }
      }
      if (v.mine.length) {
        lines.push("", "Your other work");
        for (const m of v.mine) {
          const can = m.next.filter((e) => e.allowed).map((e) => e.transition);
          lines.push(`  ${row(m.item)}`, `        ${can.length ? `can: ${can.join(", ")}` : "nothing you can move on yet"}`);
        }
      }
      if (!v.queues.length && !v.mine.length) lines.push("", "Nothing waiting for you.");
      out(lines.join("\n"), v);
      return 0;
    }
    case "test-runs": {
      need(1, "<ref>");
      const { runs, scriptSteps } = await service.testRuns(args[0]!);
      const lines = [scriptSteps ? `Manual test script: steps ${scriptSteps.join(", ") || "(none numbered)"}` : "Manual test script: the validation report cannot be read."];
      for (const r of runs) {
        const t = tally(r);
        const short = scriptSteps ? runShortfalls(r, scriptSteps) : [];
        lines.push(`${r.at}  ${r.by ? `@${r.by}` : "unknown"}  ${r.environment}${r.version ? ` @ ${r.version}` : ""}: ${t.pass} passed, ${t.fail} failed, ${t.blocked} blocked${short.length ? ` (${short.join("; ")})` : scriptSteps ? " (passes the script)" : ""}`);
      }
      if (!runs.length) lines.push("No test runs recorded.");
      out(lines.join("\n"), { runs, scriptSteps });
      return 0;
    }
    case "queue": {
      need(1, "<transition> [--state s,..]");
      const states = values.state?.split(",").map((s) => s.trim()) as State[] | undefined;
      const entries = await service.queue(args[0]!, { states });
      const lines = entries.map((e) => {
        const i = e.item;
        const head = `${e.evaluation.allowed ? "✓" : "✗"} ${i.ref.display.padEnd(6)} ${i.priority.padEnd(8)} ${i.type.padEnd(8)} ${i.title}`;
        const notes = [...e.evaluation.reasons.map((r) => `      ${r}`), ...e.criteriaFindings.map((f) => `      criteria ${f.criterion}: ${f.problem}`)];
        return [head, ...notes].join("\n");
      });
      out(lines.join("\n") || "(nothing waiting)", entries);
      return 0;
    }
    case "sync": {
      let results;
      if (values.pr) {
        if (!service.repo) throw new UsageError("No repository is configured.");
        const id = values.pr.replace(/^[#!]/, "");
        results = await service.syncPullRequest({ backend: service.repo.backend, id, display: `#${id}` });
      } else {
        results = await service.syncMerged();
      }
      const lines = results.map((r) => `${r.ref.display} (${r.pullRequest.display}): ${r.action}${r.transition ? ` ${r.transition}` : ""}${r.state ? ` → ${r.state}` : ""}${r.owner !== undefined ? `, owner ${r.owner ?? "unassigned"}` : ""}${r.reason ? `: ${r.reason}` : ""}`);
      out(lines.join("\n") || "Nothing to sync.", results);
      return results.some((r) => r.action === "refused") ? 1 : 0;
    }
    case "deployed": {
      let syncs;
      if (values.environment || values.sha) {
        if (!values.environment || !values.sha) throw new UsageError("Give both --environment and --sha, or neither for a sweep.");
        syncs = [await service.syncDeployment({ environment: values.environment, sha: values.sha, ...(values.url ? { url: values.url } : {}) })];
      } else {
        syncs = await service.syncDeployments();
      }
      const lines = syncs.flatMap((s) => {
        const head = `${s.environment} at ${s.sha.slice(0, 7)}: ${s.kind ? `the ${s.kind} environment` : "not the test or production environment in .kworum/config.yml; nothing to do"}`;
        const rows = s.results.map((r) => `  ${r.ref.display} (${r.pullRequest.display}): ${r.action}${r.transition ? ` ${r.transition}` : ""}${r.state ? ` → ${r.state}` : ""}${r.reason ? `: ${r.reason}` : ""}`);
        if (s.note) return [`${head}; ${s.note}`];
        return [head, ...(rows.length || !s.kind ? rows : ["  no item waiting on this deployment"])];
      });
      out(lines.join("\n") || "No successful deployment to the test or production environment.", syncs);
      return 0;
    }
    case "release":
    case "tagged": {
      let run;
      if (command === "tagged") {
        if (!values.tag || !values.sha) throw new UsageError("Usage: kw tagged --tag <tag> --sha <commit>");
        run = await service.releaseTag({ tag: values.tag, sha: values.sha });
      } else {
        need(1, "<version>");
        run = await service.release(args[0]!, { dryRun: values["dry-run"], comment: values.comment });
      }
      if (run.skipped) {
        out(`${run.version}: nothing released. ${run.skipped}`, run);
        return 0;
      }
      const rows = run.results.map(
        (r) => `  ${r.ref.display}${r.pullRequest ? ` (${r.pullRequest.display})` : ""}: ${r.action}${r.reason ? `: ${r.reason}` : ""}`,
      );
      const head = rows.length ? `${run.version}:` : `${run.version}: no item ${values["dry-run"] ? "to release" : "released"}.`;
      const published = run.notesUrl ? [`Release notes written to ${run.notesUrl}`] : [];
      out([head, ...rows, ...(run.notes ? ["", run.notes] : []), ...published].join("\n"), run);
      return 0;
    }
    case "audit": {
      if (!values.from) throw new UsageError("Usage: kw audit --from <YYYY-MM-DD> [--to <YYYY-MM-DD>]");
      const report = await service.audit({ from: values.from, ...(values.to ? { to: values.to } : {}) });
      out(renderCompliance(report), report);
      return 0;
    }
    case "release-notes": {
      need(1, "<version>");
      const r = await service.releaseNotes(args[0]!);
      out(r.notes, r);
      return 0;
    }
    case "standards": {
      need(1, "<architecture|devops>");
      const domain = args[0]!;
      if (!(STANDARDS_DOMAINS as readonly string[]).includes(domain)) throw new UsageError(`The domain is one of: ${STANDARDS_DOMAINS.join(", ")}.`);
      const st = await rt.standards(domain as (typeof STANDARDS_DOMAINS)[number]);
      const parts = [`${st.domain} standards from ${st.source}${st.missing.length ? ` (no ${st.missing.join(", ")})` : ""}`];
      for (const [name, text] of Object.entries(st.files)) parts.push("", `===== ${name}.md =====`, "", text.trimEnd());
      out(parts.join("\n"), st);
      return 0;
    }
    case "dashboard": {
      const days = values.days !== undefined ? Number(values.days) : 30;
      if (!Number.isInteger(days) || days < 1) throw new UsageError("--days is a whole number of days.");
      const db = await service.dashboard({ days });
      out(renderDashboard(db), db);
      return 0;
    }
    case "forecast": {
      const weeks = values.weeks !== undefined ? Number(values.weeks) : undefined;
      if (weeks !== undefined && (!Number.isInteger(weeks) || weeks < 1)) throw new UsageError("--weeks is a whole number of weeks.");
      const f = await service.forecast({ ...(args[0] ? { ref: args[0] } : {}), ...(weeks ? { weeks } : {}) });
      out(renderForecasts(f), f);
      return 0;
    }
    case "plan": {
      const plans = await service.planStatus(args[0]);
      out(plans.map(renderPlanStatus).join("\n\n") || "No open initiatives.", plans);
      return 0;
    }
    case "pr-validate": {
      need(1, "<number>");
      if (!service.repo) throw new UsageError("No repository is configured.");
      const id = args[0]!.replace(/^[#!]/, "");
      const v = await service.validatePullRequest(
        { backend: service.repo.backend, id, display: `#${id}` },
        { readFile: (path) => readFile(join(rt.root, path), "utf8").catch(() => null) },
      );
      out(renderPullRequestValidation(v), v);
      return v.passed ? 0 : 1;
    }
    case "review": {
      if (!args[0]) {
        const queue = await service.reviewQueue();
        const lines = queue.map((e) => `${e.pullRequest.ref.display} ${e.pullRequest.title} (by ${e.pullRequest.author?.login ?? "unknown"}; ${e.item.ref.display} ${e.item.title})`);
        out(lines.join("\n") || "No pull requests wait for your review.", queue);
        return 0;
      }
      if (!args[1]) {
        const v = await service.pullRequestView(args[0]);
        const pr = v.pullRequest;
        const head = [
          `${pr.ref.display} ${pr.title} (${pr.state})`,
          `  ${pr.branch} → ${pr.base ?? "?"}, by ${pr.author?.login ?? "unknown"}; approved by ${pr.approvals.map((a) => a.login).join(", ") || "nobody yet"}`,
          "",
        ];
        out([...head, renderPullRequestValidation(v.validation)].join("\n"), v);
        return 0;
      }
      if (!(REVIEW_VERDICTS as readonly string[]).includes(args[1])) throw new UsageError(`Usage: kw review <number> <${REVIEW_VERDICTS.join("|")}> --comment text`);
      if (!values.comment) throw new UsageError("A review needs --comment: what was checked, and what was found.");
      const r = await service.reviewPullRequest(args[0], { verdict: args[1] as ReviewVerdict, body: values.comment });
      out(`${r.pullRequest.display}: ${r.verdict} recorded.`, r);
      return 0;
    }
    case "gate-check": {
      const mode = values.mode;
      if (mode !== undefined && !(GATE_CHECK_MODES as readonly string[]).includes(mode)) {
        throw new UsageError(`--mode is one of: ${GATE_CHECK_MODES.join(", ")}`);
      }
      const graceMs = values.grace !== undefined ? Number(values.grace) * 1000 : 60_000;
      if (!Number.isFinite(graceMs) || graceMs < 0) throw new UsageError("--grace is a number of seconds.");
      const opts = { ...(mode ? { mode: mode as GateCheckMode } : {}), graceMs };
      const results = args[0]
        ? [await service.gateCheck(args[0], { ...opts, wait: (ms) => new Promise<void>((r) => setTimeout(r, ms)) })]
        : await service.gateCheckAll(opts);
      const shown = results.filter((r) => r.status !== "ok" && r.status !== "untracked");
      const flagNote = (r: (typeof results)[number]) =>
        r.flags ? `; flags ${[...r.flags.missing.map((f) => `-${f}`), ...r.flags.unexpected.map((f) => `+${f}`)].join(" ")} by hand` : "";
      const lines = shown.map((r) => `${r.ref.display}: ${r.status} (recorded ${r.recorded.join("+") || "none"}, audit trail ${r.expected}${flagNote(r)})`);
      out(lines.join("\n") || `${results.length} item(s) checked: each is in the state its audit trail gives.`, results);
      return 0;
    }
    case "nudge": {
      const { enabled, results } = await service.nudge({ dryRun: values["dry-run"] });
      if (!enabled) {
        out("Nudges are off: policy.nudges is not set in .kworum/config.yml.", { enabled, results });
        return 0;
      }
      const why = (r: (typeof results)[number]) =>
        r.reasons
          .map((x) =>
            x.kind === "wip"
              ? `${x.scope === "state" ? x.what : `@${x.what}`} over its WIP limit (${x.count}/${x.limit})`
              : x.kind === "waiting"
                ? `${x.days}d in ${x.what}`
                : x.kind === "flagged"
                  ? `${x.what} ${x.days}d`
                  : `${x.days}d past ${x.what}`,
          )
          .join(", ");
      const lines = results.map((r) => `${r.ref.display}: ${r.status} (${why(r)}) for ${r.who.map((w) => `@${w}`).join(" ") || "nobody"}: ${r.title}`);
      out(lines.join("\n") || "Nothing needs a nudge.", { enabled, results });
      return 0;
    }
    case "project": {
      if (args[0] !== "sync") throw new UsageError("Usage: kw project sync [<ref>] [--dry-run] [--if-configured]");
      if (values["if-configured"] && !(rt.config.tracker.backend === "github" && rt.config.tracker.github?.project)) {
        out("No project board is configured.", { configured: false });
        return 0;
      }
      const r = await syncProjectBoard(rt, { ...(args[1] ? { ref: args[1] } : {}), dryRun: values["dry-run"] });
      const lines = [`${r.project.title} (${r.project.url}): ${r.changes.length ? `${r.changes.length} change(s)${values["dry-run"] ? " (dry run)" : ""}` : "up to date"}`];
      for (const c of r.changes) lines.push(`  ${c}`);
      for (const w of r.warnings) lines.push(`  warning: ${w}`);
      out(lines.join("\n"), { configured: true, ...r });
      return 0;
    }
    case "digest": {
      const r = await runDigest(rt, { dryRun: values["dry-run"] });
      const note = {
        off: "The digest is off: policy.digest is not set in .kworum/config.yml.",
        nothing: "",
        "dry-run": "Not posted (--dry-run).",
        "no-webhook": `Not posted: ${DIGEST_WEBHOOK_ENV} is not set. Set it to the chat's incoming-webhook URL (in CI, from a secret).`,
        posted: `Posted for ${r.people.map((p) => `@${p}`).join(", ")}.`,
      }[r.status];
      out([r.markdown, note].filter(Boolean).join("\n\n"), r);
      return 0;
    }
    case "export": {
      if (args[0] === "dashboard") {
        if (values["if-configured"] && !rt.config.exports?.dashboard) {
          out("No dashboard export is configured.", { configured: false });
          return 0;
        }
        const d = await exportDashboard(rt);
        out(d.markdown.trimEnd(), { configured: true, ...d });
        return 0;
      }
      if (args[0] !== "roadmap") throw new UsageError("Usage: kw export <roadmap [--check] | dashboard> [--if-configured]");
      if (values["if-configured"] && !rt.config.exports?.roadmap) {
        out("No roadmap export is configured.", { configured: false });
        return 0;
      }
      const r = await exportRoadmapFile(rt, { check: values.check });
      const lines = [r.changed ? `${r.path}: ${values.check ? "out of date" : "updated"}` : `${r.path}: up to date`];
      for (const c of r.changes) lines.push(`  ${c}`);
      for (const w of r.warnings) lines.push(`  warning: ${w}`);
      out(lines.join("\n"), { configured: true, ...r, text: undefined });
      return values.check && r.changed ? 1 : 0;
    }
    case "check": {
      need(2, "<ref> <transition>");
      const ev = await service.evaluate(args[0]!, args[1]!, act);
      const lines = [`${ev.allowed ? "ALLOWED" : "REFUSED"}: ${ev.transition} (${ev.from} → ${ev.to})`];
      for (const r of ev.reasons) lines.push(`  - ${r}`);
      for (const w of ev.warnings) lines.push(`  ⚠ ${w}`);
      out(lines.join("\n"), ev);
      return ev.allowed ? 0 : 1;
    }
    case "transition": {
      if (values.all) {
        need(1, "--all <transition>");
        const results = await service.transitionQueue(args[0]!, { ...act, dryRun: values["dry-run"] });
        const lines = results.map(
          (r) => `${r.ref.display} ${r.title}: ${r.dryRun ? (r.reasons.length ? "would be refused" : "would move") : r.done ? "done" : "refused"}${r.reasons.length ? `\n  - ${r.reasons.join("\n  - ")}` : ""}`,
        );
        out(lines.join("\n") || `Nothing waiting for ${args[0]}.`, results);
        return results.some((r) => !r.done && !r.dryRun) ? 1 : 0;
      }
      need(2, "<ref> <transition>");
      const r = await service.transition(args[0]!, args[1]!, act);
      const lines = [`${r.item.ref.display}: ${r.evaluation.from} → ${r.evaluation.to}; owner ${r.owner?.login ?? "unassigned"}`];
      for (const w of r.evaluation.warnings) lines.push(`  ⚠ ${w}`);
      out(lines.join("\n"), r);
      return 0;
    }
    case "triage": {
      const results = args[0]
        ? [await service.triage(args[0], { dryRun: values["dry-run"] })]
        : await service.triageRecent({ dryRun: values["dry-run"], all: values.all, ...(values.days ? { days: Number(values.days) } : {}) });
      const lines = results.map((r) =>
        r.status === "skipped"
          ? `${r.ref.display}: skipped (${r.reason})`
          : `${r.ref.display}: ${r.status} as a ${r.type}${r.problems.length ? `; needs ${r.problems.length} answer${r.problems.length === 1 ? "" : "s"}` : ""}${r.duplicates.length ? `; may duplicate ${r.duplicates.join(", ")}` : ""}`,
      );
      out(lines.join("\n") || "Nothing to triage.", results);
      return 0;
    }
    case "block": {
      need(1, "<ref> --comment <what blocks it>");
      await service.block(args[0]!, values.comment ?? "");
      out(`${args[0]}: blocked`, { ref: args[0], blocked: true });
      return 0;
    }
    case "retype": {
      need(2, "<ref> <bug|feature>");
      if (args[1] !== "bug" && args[1] !== "feature") throw new UsageError("Usage: kw retype <ref> <bug|feature>");
      await service.retype(args[0]!, args[1], { comment: values.comment });
      out(`${args[0]}: now a ${args[1]}`, { ref: args[0], type: args[1] });
      return 0;
    }
    case "link": {
      need(3, "<ref> <kind> <ref>");
      if (!(LINK_KINDS as readonly string[]).includes(args[1]!)) throw new UsageError(`The kind is one of: ${LINK_KINDS.join(", ")}.`);
      await service.link(args[0]!, args[1] as LinkKind, args[2]!);
      out(`${args[0]} ${args[1]} ${args[2]}`, { from: args[0], kind: args[1], to: args[2] });
      return 0;
    }
    case "unblock": {
      need(1, "<ref> [--comment text]");
      await service.unblock(args[0]!, { comment: values.comment });
      out(`${args[0]}: unblocked`, { ref: args[0], blocked: false });
      return 0;
    }
    case "command": {
      need(1, "<ref> --by <login>");
      const r = await service.command(args[0]!, readFileSync(0, "utf8"));
      const why = (r.reasons ?? []).map((x) => `\n  ${x}`).join("");
      out(`${args[0]}: ${r.status}${r.verb ? ` (${r.verb})` : ""}${why}`, r);
      return 0; // a refusal is answered on the item: the command ran
    }
    case "commit": {
      need(2, "<ref> <YYYY-MM-DD>");
      const r = await service.commit(args[0]!, args[1]!, { comment: values.comment });
      out(`${r.ref.display}: committed to ${r.date}${r.previous ? ` (was ${r.previous})` : ""}`, r);
      return 0;
    }
    case "bootstrap": {
      if (!service.tracker.bootstrap) {
        out("This backend needs no bootstrap.", []);
        return 0;
      }
      const changes = await service.tracker.bootstrap({ dryRun: values["dry-run"] });
      out(changes.length ? (values["dry-run"] ? "Would:\n  " : "Done:\n  ") + changes.join("\n  ") : "Nothing to do.", changes);
      return 0;
    }
    case "backlog": {
      need(1, "<plan.md> [--dry-run] [--mark-ready] [--initiative ref]");
      const r = await createBacklogFromFile(rt, args[0]!, {
        dryRun: values["dry-run"],
        markReady: values["mark-ready"],
        initiative: values.initiative,
      });
      const verb = { create: r.dryRun ? "would create" : "not created", "skip-existing": "exists", created: "created", failed: "FAILED" } as const;
      const lines = [`Backlog for ${r.initiative ?? "(no initiative)"}${r.dryRun ? " (dry run)" : ""}:`];
      for (const i of r.items) {
        lines.push(`  ${i.id.padEnd(5)} ${verb[i.action].padEnd(12)} ${(i.ref ?? "").padEnd(6)} [${i.type}] ${i.title}${i.state ? ` → ${i.state}` : ""}${i.error ? `: ${i.error}` : ""}`);
      }
      for (const e of r.errors) lines.push(`  error: ${e}`);
      for (const w of r.warnings) lines.push(`  warning: ${w}`);
      out(lines.join("\n"), r);
      return r.errors.length ? 1 : 0;
    }
    case "rules": {
      const t = service.gates.config.transitions;
      out(t.map((r) => `${r.name.padEnd(18)} ${r.from.join("|")} → ${r.to}  by ${r.system ? "automation" : r.roles.join("|")}${r.requires.length ? `  requires ${r.requires.join(", ")}` : ""}`).join("\n"), t);
      return 0;
    }
    default:
      throw new UsageError(`Unknown command "${command}"\n\n${USAGE}`);
  }
}

class UsageError extends Error {}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function formatItem(i: WorkItem, gate: string): string {
  const lines = [
    `${i.ref.display} [${i.type}] ${i.title}`,
    `  state: ${i.state} (gate ${gate})  owner: ${i.owner?.login ?? "unassigned"}  priority: ${i.priority}${i.severity ? `  severity: ${i.severity}` : ""}${i.flags.length ? `  flags: ${i.flags.join(", ")}` : ""}`,
  ];
  if (i.summary) lines.push("", `  ${i.summary.replace(/\n/g, "\n  ")}`);
  if (i.acceptanceCriteria.length) {
    lines.push("", "  Acceptance criteria:");
    for (const c of i.acceptanceCriteria) lines.push(`    ${c.id}: ${c.text}`);
  }
  if (i.definitionOfDone.length) {
    lines.push("", "  Definition of done:");
    for (const d of i.definitionOfDone) lines.push(`    [${d.done ? "x" : " "}] ${d.text}`);
  }
  if (i.links.length) lines.push("", `  Links: ${i.links.map((l) => `${l.kind} ${l.ref.display}`).join(", ")}`);
  if (i.references.length) lines.push(`  References: ${i.references.join(", ")}`);
  return lines.join("\n");
}

// Set exitCode rather than calling process.exit(): exiting while HTTP keep-alive sockets are
// still closing trips a libuv assertion on Windows ("UV_HANDLE_CLOSING") and crashes the process.
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = e instanceof SdlcError ? 1 : 2;
  },
);
