/**
 * Who made each state change (ADR-011). A tracker records the account that changed an item's
 * state. When that is an automation account acting for a person (a comment command), the audit
 * comment the same account wrote for the move names the person, and the change is credited to
 * them: owner rules (`actorOf:<state>`) and separation of duties then see who really acted.
 *
 * Only an automation account's changes are re-credited, and only from an audit comment that
 * account wrote itself, so a person cannot credit their own change to someone else this way.
 */
import { sameLogin } from "./roles.js";
import type { SdlcEvent, WorkItemComment } from "./types.js";

const FOR_PERSON = /^\*\*SDLC\*\* `[a-z0-9-]+`: `([a-z-]+)`(?: → `([a-z-]+)`)? by @([A-Za-z0-9][\w.-]*)/;
/** The audit comment follows the change it records, within this long. */
const WINDOW_MS = 10 * 60_000;
/** Clocks of the two records may differ slightly. */
const SKEW_MS = 60_000;

export function attributeHistory(history: readonly SdlcEvent[], comments: readonly WorkItemComment[]): SdlcEvent[] {
  if (!history.some((e) => e.kind === "state-changed" && e.actor?.bot)) return [...history];
  const audits = comments.flatMap((c) => {
    const m = FOR_PERSON.exec(c.body.trimStart());
    return m && c.author?.bot ? [{ to: m[2] ?? m[1]!, login: m[3]!, author: c.author.login, at: Date.parse(c.at) }] : [];
  });
  const used = new Set<number>();
  return history.map((e) => {
    if (e.kind !== "state-changed" || !e.actor?.bot) return e;
    const at = Date.parse(e.at);
    const i = audits.findIndex(
      (a, j) => !used.has(j) && a.to === e.to && sameLogin(a.author, e.actor!.login) && a.at >= at - SKEW_MS && a.at <= at + WINDOW_MS,
    );
    if (i < 0) return e;
    used.add(i);
    return { ...e, actor: { login: audits[i]!.login } };
  });
}
