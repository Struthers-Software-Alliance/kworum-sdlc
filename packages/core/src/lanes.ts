/**
 * Lanes as settings (ADR-013): `policy.testing.automated` and `policy.uat.skip` add rules applied
 * as soon as an item enters a state (`trigger: entered`), so a team changes its lanes in
 * `.kworum/config.yml`, not in `gates.yml`. Pure.
 */
import type { GatesConfig, RepoConfig, TransitionRule } from "./config.js";
import type { WorkItemType } from "./types.js";

/** The rule names the lanes add. */
export const LANE_RULES = { testsAutomated: "tests-automated", uatWaived: "uat-waived" } as const;

export type LanePolicy = Pick<RepoConfig["policy"], "testing" | "uat">;

const plural = (types: readonly WorkItemType[]) => types.map((t) => `${t}s`).join(", ");

/** The gate rules with the repository's lanes added (unchanged without any). */
export function withLanes(gates: GatesConfig, policy: Partial<LanePolicy> | undefined): GatesConfig {
  const automated = [...new Set(policy?.testing?.automated ?? [])];
  const skip = [...new Set(policy?.uat?.skip ?? [])];
  if (!automated.length && !skip.length) return gates;
  const added: TransitionRule[] = [];
  if (automated.length) {
    added.push({
      name: LANE_RULES.testsAutomated,
      from: ["testing"],
      to: "uat",
      roles: [],
      system: true,
      trigger: "entered",
      types: automated,
      requires: ["not-blocked", "validation-report-complete"],
      addFlags: [],
      removeFlags: [],
      owner: "actorOf:ready",
      note: `Testing is automated for ${plural(automated)} (policy.testing.automated): the merged change's tests and validation report stand for a manual test run.`,
    });
  }
  if (skip.length) {
    added.push({
      name: LANE_RULES.uatWaived,
      from: ["uat"],
      to: "uat",
      roles: [],
      system: true,
      trigger: "entered",
      types: skip,
      requires: ["not-blocked"],
      addFlags: ["uat-passed"],
      removeFlags: [],
      owner: "none",
      note: `${plural(skip).replace(/^./, (c) => c.toUpperCase())} need no UAT sign-off (policy.uat.skip): it is released the way this repository releases.`,
    });
  }
  const names = new Set(added.map((r) => r.name));
  return { ...gates, transitions: [...gates.transitions.filter((t) => !names.has(t.name)), ...added] };
}
