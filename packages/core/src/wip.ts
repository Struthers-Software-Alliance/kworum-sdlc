/**
 * Work-in-progress limits (ADR-017): how many items may be in a state at once, and how many one
 * person may have in progress. A limit is a signal, not a gate: a breach is reported on the item
 * that went over it (through the nudges), in the digest and on the dashboard. Pure.
 */
import { z } from "zod";
import type { SdlcEvent, State, WorkItem } from "./types.js";

/** The states a limit can be set on: those where work waits or is worked on. */
export const WIP_STATES = ["intake", "ready", "design", "development", "review", "testing", "uat"] as const;
/** A person's work in progress: what they own past `ready` and before it is done. */
const STARTED: readonly State[] = ["design", "development", "review", "testing", "uat"];

export const WipPolicySchema = z.object({
  /** The most items a state may hold at once. */
  states: z.partialRecord(z.enum(WIP_STATES), z.number().int().positive()).default({}),
  /** The most items one person may have in progress (owned, from design to UAT). */
  person: z.number().int().positive().optional(),
});
export type WipPolicy = z.infer<typeof WipPolicySchema>;

export interface WipInput {
  item: WorkItem;
  history: readonly SdlcEvent[];
}

export interface WipBreach {
  scope: "state" | "person";
  /** The state, or the person's login. */
  what: string;
  count: number;
  limit: number;
  /** The items counted, as references. */
  refs: string[];
  /** The item that went over the limit: the last to enter the state, or the person's latest started. */
  latest: WorkItem;
}

/** Counted: open items that are work (not initiatives), not already done and waiting for release. */
const counted = (e: WipInput) => e.item.type !== "initiative" && !e.item.flags.includes("uat-passed");

const entered = (e: WipInput) => {
  const h = [...e.history].reverse().find((x) => x.kind === "state-changed" && x.to === e.item.state);
  return h ? Date.parse(h.at) : 0;
};

/** The limits the open items are over, if any. */
export function wipBreaches(open: readonly WipInput[], policy: WipPolicy | undefined): WipBreach[] {
  if (!policy) return [];
  const items = open.filter(counted);
  const out: WipBreach[] = [];
  const breach = (scope: WipBreach["scope"], what: string, limit: number, group: WipInput[]) => {
    if (group.length <= limit) return;
    const sorted = [...group].sort((a, b) => entered(a) - entered(b));
    out.push({ scope, what, count: group.length, limit, refs: sorted.map((e) => e.item.ref.display), latest: sorted.at(-1)!.item });
  };
  for (const state of WIP_STATES) {
    const limit = policy.states[state];
    if (limit !== undefined) breach("state", state, limit, items.filter((e) => e.item.state === state));
  }
  if (policy.person !== undefined) {
    const byOwner = new Map<string, WipInput[]>();
    for (const e of items.filter((x) => x.item.owner && STARTED.includes(x.item.state))) {
      const key = e.item.owner!.login.toLowerCase();
      byOwner.set(key, [...(byOwner.get(key) ?? []), e]);
    }
    for (const group of byOwner.values()) breach("person", group[0]!.item.owner!.login, policy.person, group);
  }
  return out;
}
