/**
 * Deterministic review of acceptance criteria. It catches the mechanical problems (shape, vague
 * words); the quality-validator subagent handles judgment (missing scenarios, testability).
 */
import type { Criterion } from "./types.js";

/** Words that make a criterion unverifiable unless a measure is given. */
const VAGUE = [
  "fast", "quickly", "slow", "easy", "easily", "simple", "user-friendly", "intuitive", "seamless", "seamlessly",
  "appropriate", "appropriately", "properly", "correctly", "as expected", "should work", "works well", "robust",
  "efficient", "efficiently", "reasonable", "nice", "good", "better", "etc", "and so on", "various", "some",
  "several", "many", "a few", "user friendly", "clean", "modern", "responsive",
];

export interface CriteriaFinding {
  criterion: string;
  problem: string;
}

export function reviewCriteria(criteria: readonly Pick<Criterion, "id" | "text">[]): CriteriaFinding[] {
  const out: CriteriaFinding[] = [];
  const seen = new Map<string, string>();
  for (const c of criteria) {
    const text = c.text.trim();
    const lower = text.toLowerCase();
    if (!/\bgiven\b/.test(lower) || !/\bwhen\b/.test(lower) || !/\bthen\b/.test(lower)) {
      out.push({ criterion: c.id, problem: "Not in Given/When/Then form." });
    }
    for (const w of VAGUE) {
      const re = new RegExp(`(^|[^a-z-])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z-])`);
      if (re.test(lower)) {
        out.push({ criterion: c.id, problem: `"${w}" is vague: say what is observed or measured.` });
        break;
      }
    }
    if (/\band\/or\b/.test(lower)) out.push({ criterion: c.id, problem: '"and/or" is ambiguous: split it, or say which.' });
    if (/\b(tbd|todo|\?\?\?)\b/i.test(text)) out.push({ criterion: c.id, problem: "Contains an open placeholder (TBD/TODO)." });
    const key = lower.replace(/\s+/g, " ");
    const dup = seen.get(key);
    if (dup) out.push({ criterion: c.id, problem: `Duplicates ${dup}.` });
    else seen.set(key, c.id);
  }
  return out;
}
