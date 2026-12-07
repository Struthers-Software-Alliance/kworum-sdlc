/**
 * Comment commands (ADR-011): `/kw <what>` in a comment on a work item, for people who work in
 * the tracker's own pages rather than in Claude Code or a terminal. An automation account runs
 * the command as the person who wrote it, through the same gates as every other way in. A
 * refusal, an unknown command and `/kw help` are answered with a comment; a change leaves the
 * usual audit comment. Pure: parsing and the replies. SdlcService.command runs them.
 */
import type { TransitionRule } from "./config.js";
import type { Evaluation } from "./gates.js";
import type { WorkItem } from "./types.js";

export const COMMAND_PREFIX = "/kw";

export interface Command {
  /** The command's first word after `/kw`, lower case (`help` when there is none). */
  verb: string;
  /** Everything after the verb: the rest of its line, then the comment's other lines. */
  rest: string;
  /** The command line as written, for replies. */
  line: string;
}

/** The command a comment gives: its first non-empty line starts with `/kw`. Otherwise null. */
export function parseCommand(body: string): Command | null {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const first = lines.findIndex((l) => l.trim());
  if (first < 0) return null;
  const m = /^\s*\/kw(?:\s+(.*))?$/i.exec(lines[first]!);
  if (!m) return null;
  const words = (m[1] ?? "").trim().split(/\s+/).filter(Boolean);
  const verb = (words.shift() ?? "help").toLowerCase();
  const rest = [words.join(" "), ...lines.slice(first + 1)].join("\n").trim();
  return { verb, rest, line: lines[first]!.trim() };
}

/** The first word of a command's rest, and what follows it. */
export function firstWord(rest: string): [string, string] {
  const m = /^(\S+)\s*([\s\S]*)$/.exec(rest.trim());
  return m ? [m[1]!, m[2]!.trim()] : ["", ""];
}

export const DATE_ARG = /^\d{4}-\d{2}-\d{2}$/;

/** How to write the command for a transition. */
export function commandSyntax(rule: TransitionRule): string {
  const date = rule.to === "development" && !rule.from.includes("development") ? " [YYYY-MM-DD]" : "";
  const text = rule.requires.includes("comment-required") ? " <why>" : " [comment]";
  return `${COMMAND_PREFIX} ${rule.name}${date}${text}`;
}

const OTHER_COMMANDS = [
  "`/kw assign @login [why]` (or `none`, to put it back in its queue)",
  "`/kw commit YYYY-MM-DD [why]` (the date it will be done by)",
  "`/kw block <why>` and `/kw unblock [comment]`",
  "`/kw type bug` or `/kw type feature` (before work starts)",
];

/** The answer to `/kw help`: what this person can do with the item now, and how. */
export function renderHelp(login: string, item: WorkItem, evaluations: readonly Evaluation[], rules: readonly TransitionRule[]): string {
  const rule = (name: string) => rules.find((r) => r.name === name);
  const open = evaluations.filter((e) => e.allowed && !rule(e.transition)?.system);
  const closed = evaluations.filter((e) => !e.allowed && !rule(e.transition)?.system);
  const owner = item.owner ? `@${item.owner.login}` : "unassigned";
  const lines = [`**SDLC** @${login}: what you can do with ${item.ref.display} (\`${item.state}\`, owner: ${owner}).`, ""];
  if (open.length) {
    for (const e of open) lines.push(`- \`${commandSyntax(rule(e.transition)!)}\`: \`${e.from}\` → \`${e.to}\`${e.warnings.length ? ` (${e.warnings.join(" ")})` : ""}`);
  } else {
    lines.push("- No step is open to you now.");
  }
  if (closed.length) {
    lines.push("", "Not open to you now:");
    for (const e of closed) lines.push(`- \`${e.transition}\`: ${e.reasons.join(" ")}`);
  }
  lines.push("", `Also: ${OTHER_COMMANDS.join("; ")}.`);
  return lines.join("\n");
}

/** The answer to a command that was refused, or could not run. */
export function renderRefusal(cmd: Command, login: string, reasons: readonly string[]): string {
  return [`**SDLC** \`${cmd.line}\` from @${login} was not done:`, "", ...reasons.map((r) => `- ${r}`), "", "`/kw help` lists what you can do with this item."].join("\n");
}

/** The answer to a command Kworum does not know. */
export function renderUnknown(cmd: Command, login: string, transitions: readonly string[]): string {
  return [
    `**SDLC** @${login}: \`${COMMAND_PREFIX} ${cmd.verb}\` is not a command.`,
    "",
    `The steps are named after the workflow's transitions (${transitions.map((t) => `\`${t}\``).join(", ")}). \`/kw help\` lists those open to you on this item.`,
  ].join("\n");
}

export interface CommandResult {
  /** done: the change was made; refused: answered with why not; help and unknown: answered; ignored: not a command. */
  status: "done" | "refused" | "help" | "unknown" | "ignored";
  verb?: string;
  reasons?: string[];
}
