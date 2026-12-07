/**
 * The daily digest (ADR-015): for each person in an SDLC role, what waits in the queues their
 * roles work and what they own that has gone stale, posted once a day to the team's chat. Pure:
 * SdlcService.digest gathers it; the caller posts the payload to the webhook.
 */
import { z } from "zod";
import type { NudgeReason } from "./nudges.js";
import type { Role, State } from "./types.js";

/** The chat tools whose incoming webhooks the digest can post to. */
export const DIGEST_CHATS = ["slack", "teams"] as const;
export type DigestChat = (typeof DIGEST_CHATS)[number];

export const DigestPolicySchema = z.object({
  /** The chat the webhook belongs to: the payload's format. The URL is a secret, never in this file. */
  chat: z.enum(DIGEST_CHATS),
  /**
   * Tracker login → chat member to mention: a Slack member id (U…), or a Teams user's sign-in
   * name (UPN). People not listed are named, not mentioned.
   */
  mentions: z.record(z.string().min(1), z.string().min(1)).default({}),
  /** At most this many items listed per queue and per person's stale work; the rest are counted. */
  limit: z.number().int().positive().default(5),
});
export type DigestPolicy = z.infer<typeof DigestPolicySchema>;

export interface DigestItem {
  ref: string;
  title: string;
  state: State;
  url?: string;
}

export interface PersonDigest {
  login: string;
  roles: Role[];
  /** The queues the person's roles work, with the items in them nobody owns or the person owns. */
  queues: { transition: string; label: string; items: DigestItem[] }[];
  /** Open items the person owns that passed a nudge limit (waiting, flagged, overdue). */
  stale: (DigestItem & { reasons: NudgeReason[] })[];
  /** Open items the person owns. */
  owned: number;
}

export interface Digest {
  /** The day it is for, YYYY-MM-DD. */
  date: string;
  /** Only people with something waiting or stale, in the order of the roles, then by login. */
  people: PersonDigest[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function why(r: NudgeReason): string {
  if (r.kind === "wip") return r.scope === "state" ? `took ${r.what} over its limit of ${r.limit} (${r.count} items)` : `${r.count} items in progress, over the limit of ${r.limit} each`;
  if (r.kind === "waiting") return `${plural(r.days, "day")} in ${r.what} (limit ${r.limit})`;
  if (r.kind === "flagged") return `${r.what === "blocked" ? "blocked" : "waiting for clarification"} for ${plural(r.days, "day")}`;
  return `${plural(r.days, "day")} past its committed date, ${r.what}`;
}

/**
 * The digest's lines in a neutral form, for each renderer to format: a heading line, an item
 * under it (with what makes it stale), or a count of the items not listed.
 */
type Line = { kind: "head"; text: string } | { kind: "item"; item: DigestItem; note?: string } | { kind: "more"; text: string };

interface Section {
  login: string;
  roles: string;
  lines: Line[];
}

function sections(d: Digest, limit: number): Section[] {
  return d.people.map((p) => {
    const lines: Line[] = [];
    const list = <T extends DigestItem>(items: readonly T[], note?: (i: T) => string) => {
      for (const i of items.slice(0, limit)) lines.push({ kind: "item", item: i, ...(note ? { note: note(i) } : {}) });
      if (items.length > limit) lines.push({ kind: "more", text: `and ${items.length - limit} more` });
    };
    for (const q of p.queues) {
      lines.push({ kind: "head", text: `${q.label}: ${plural(q.items.length, "item")}` });
      list(q.items);
    }
    if (p.stale.length) {
      lines.push({ kind: "head", text: `Yours that need attention: ${p.stale.length} of the ${plural(p.owned, "open item")} you own` });
      list(p.stale, (s) => s.reasons.map(why).join("; "));
    }
    return { login: p.login, roles: p.roles.join(", "), lines };
  });
}

const title = (d: Digest) => `SDLC digest for ${d.date}`;
const EMPTY = "Nothing waits for anyone.";

/** A line's text, with its item's reference in a renderer's link syntax and its text escaped. */
function format(l: Line, link: (i: DigestItem) => string, esc: (s: string) => string = (s) => s): string {
  if (l.kind !== "item") return esc(l.text);
  return `${link(l.item)} ${esc(l.item.title)} (${l.item.state})${l.note ? `: ${esc(l.note)}` : ""}`;
}

const mdLink = (i: DigestItem) => (i.url ? `[${i.ref}](${i.url})` : i.ref);

/** The digest as markdown: the run summary, and what `kw digest` prints. */
export function renderDigest(d: Digest, policy: Pick<DigestPolicy, "limit"> = { limit: 5 }): string {
  if (!d.people.length) return `## ${title(d)}\n\n${EMPTY}`;
  const out = [`## ${title(d)}`];
  for (const s of sections(d, policy.limit)) {
    out.push("", `### @${s.login} (${s.roles})`, "");
    for (const l of s.lines) out.push(`${l.kind === "head" ? "" : "  "}- ${format(l, mdLink)}`);
  }
  return out.join("\n");
}

/** The body to post to the chat's incoming webhook. */
export function digestPayload(d: Digest, policy: DigestPolicy): unknown {
  return policy.chat === "slack" ? slackPayload(d, policy) : teamsPayload(d, policy);
}

const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Slack: one message in Slack's markup. Mentions are `<@member>`. */
function slackPayload(d: Digest, policy: DigestPolicy): unknown {
  const lines = [`*${title(d)}*`];
  if (!d.people.length) lines.push(EMPTY);
  for (const s of sections(d, policy.limit)) {
    const member = policy.mentions[s.login];
    lines.push("", `${member ? `<@${member}>` : `*${slackEscape(s.login)}*`} (${s.roles})`);
    for (const l of s.lines) {
      const text = format(l, (i) => (i.url ? `<${i.url}|${slackEscape(i.ref)}>` : slackEscape(i.ref)), slackEscape);
      lines.push(`${l.kind === "head" ? "•" : "    ◦"} ${text}`);
    }
  }
  return { text: lines.join("\n") };
}

/**
 * Teams: an Adaptive Card message, the body a Teams workflow started by "when a Teams webhook
 * request is received" posts to a channel. Mentions are `<at>` entities naming the person's UPN.
 */
function teamsPayload(d: Digest, policy: DigestPolicy): unknown {
  const body: unknown[] = [{ type: "TextBlock", text: title(d), weight: "Bolder", size: "Medium", wrap: true }];
  const entities: unknown[] = [];
  if (!d.people.length) body.push({ type: "TextBlock", text: EMPTY, wrap: true });
  for (const s of sections(d, policy.limit)) {
    const member = policy.mentions[s.login];
    if (member) entities.push({ type: "mention", text: `<at>${s.login}</at>`, mentioned: { id: member, name: s.login } });
    const lines = s.lines.map((l) => `${l.kind === "head" ? "- " : "    - "}${format(l, mdLink)}`);
    body.push({ type: "TextBlock", text: `${member ? `<at>${s.login}</at>` : `**${s.login}**`} (${s.roles})`, wrap: true, spacing: "Medium" });
    body.push({ type: "TextBlock", text: lines.join("\n"), wrap: true, spacing: "None" });
  }
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body,
          msteams: { width: "Full", ...(entities.length ? { entities } : {}) },
        },
      },
    ],
  };
}
