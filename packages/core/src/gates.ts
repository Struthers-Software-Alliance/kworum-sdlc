/** The gate engine: decides whether a transition is allowed. It never mutates anything. */
import type { CheckContext } from "./checks.js";
import { getCheck } from "./checks.js";
import type { CreationRule, GatesConfig, TransitionRule } from "./config.js";
import { sameLogin } from "./roles.js";
import type { Person, Role, SdlcEvent, State, WorkItem, WorkItemType } from "./types.js";

export type SelfApprovalPolicy = "block" | "warn" | "off";

export interface Actor {
  person: Person | null;
  roles: Role[];
  /** CI / automation acting on backend events (merges, deployments). */
  system: boolean;
}

export interface Evaluation {
  transition: string;
  from: State;
  to: State;
  allowed: boolean;
  /** Why it is refused (empty when allowed). */
  reasons: string[];
  /** Allowed, but recorded (e.g. separation-of-duties warnings). */
  warnings: string[];
}

export interface EvaluationContext extends CheckContext {
  history: SdlcEvent[];
}

export class GateEngine {
  constructor(
    readonly config: GatesConfig,
    private readonly selfApprovalOverrides: Record<string, SelfApprovalPolicy> = {},
  ) {
    // Fail fast on typos in gates.yml rather than at the first transition.
    for (const t of config.transitions) t.requires.forEach(getCheck);
    for (const c of Object.values(config.creation)) c.requires.forEach(getCheck);
    for (const name of Object.keys(selfApprovalOverrides)) {
      if (!config.transitions.some((t) => t.name === name)) {
        throw new Error(`policy.selfApproval names unknown transition "${name}"`);
      }
    }
  }

  gateOf(state: State): string {
    return this.config.states[state]?.gate ?? state;
  }

  isTerminal(state: State): boolean {
    return this.config.states[state]?.terminal ?? false;
  }

  rule(name: string): TransitionRule {
    const r = this.config.transitions.find((t) => t.name === name);
    if (!r) throw new Error(`Unknown transition "${name}". Known: ${this.config.transitions.map((t) => t.name).join(", ")}`);
    return r;
  }

  creationRule(type: WorkItemType): CreationRule {
    const r = this.config.creation[type];
    if (!r) throw new Error(`No creation rule for type "${type}"`);
    return r;
  }

  /** Transitions whose `from` and `types` match the item (not yet checking roles or preconditions). */
  candidates(item: Pick<WorkItem, "state" | "type">): TransitionRule[] {
    return this.config.transitions.filter(
      (t) => t.from.includes(item.state) && (!t.types || t.types.includes(item.type)),
    );
  }

  async evaluate(item: WorkItem, rule: TransitionRule, actor: Actor, ctx: EvaluationContext): Promise<Evaluation> {
    const reasons: string[] = [];
    const warnings: string[] = [];

    if (!rule.from.includes(item.state)) {
      reasons.push(`${item.ref.display} is in "${item.state}"; ${rule.name} needs one of: ${rule.from.join(", ")}.`);
    }
    if (rule.types && !rule.types.includes(item.type)) {
      reasons.push(`${rule.name} does not apply to ${item.type} items (only ${rule.types.join(", ")}).`);
    }

    if (rule.system) {
      if (!actor.system) reasons.push(`${rule.name} happens automatically (CI on a backend event); it cannot be done by hand.`);
    } else if (actor.system) {
      reasons.push(`${rule.name} must be done by a person in role: ${rule.roles.join(" or ")}.`);
    } else if (!rule.roles.some((r) => actor.roles.includes(r))) {
      const who = actor.person?.login ?? "unknown user";
      const has = actor.roles.length ? actor.roles.join(", ") : "no SDLC roles";
      reasons.push(`${rule.name} needs role ${rule.roles.join(" or ")}; ${who} has ${has}.`);
    }

    for (const name of rule.requires) {
      const failure = await getCheck(name)(item, ctx);
      if (failure) reasons.push(failure);
    }

    const sa = rule.selfApproval;
    const policy: SelfApprovalPolicy = this.selfApprovalOverrides[rule.name] ?? sa?.policy ?? "off";
    if (sa && policy !== "off" && actor.person) {
      const prior = lastActorInto(ctx.history, sa.against);
      if (prior && sameLogin(prior.login, actor.person.login)) {
        const msg = `Separation of duties: ${actor.person.login} also moved this item into "${sa.against}".`;
        if (policy === "block") reasons.push(`${msg} Someone else must perform ${rule.name}.`);
        else warnings.push(msg);
      }
    }

    return { transition: rule.name, from: item.state, to: rule.to, allowed: reasons.length === 0, reasons, warnings };
  }
}

/** An owner set within this long of an item's creation was set by its creation rule. */
const CREATION_WINDOW_MS = 60_000;

/**
 * Who most recently moved the item into `state` (null if never, or unknown). An item created in
 * that state was put there by its creation rule, and the owner the rule gave it does the work
 * there: a defect is fixed by its engineer, not the tester who filed it. So it is that owner, or
 * the creator when the rule named nobody.
 */
export function lastActorInto(history: SdlcEvent[], state: State): Person | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    if (e?.kind !== "state-changed" || e.to !== state) continue;
    if (e.from !== null) return e.actor;
    const at = Date.parse(e.at);
    for (const h of history) {
      if (h.kind === "owner-changed" && h.owner && Math.abs(Date.parse(h.at) - at) <= CREATION_WINDOW_MS) return h.owner;
    }
    return e.actor;
  }
  return null;
}
