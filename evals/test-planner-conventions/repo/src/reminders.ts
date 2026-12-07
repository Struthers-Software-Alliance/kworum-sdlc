import type { Clock } from "./clock.js";
import type { Mailer } from "./mailer.js";

export interface SavedProgress {
  respondentEmail: string;
  formId: string;
  expiresAt: number;
  reminderSentAt?: number;
}

const HOUR = 3_600_000;

/** Saved progress that expires within the next `hours` hours and has not been reminded. */
export function dueReminders(saved: SavedProgress[], clock: Clock, hours = 24): SavedProgress[] {
  const now = clock.now();
  return saved.filter((s) => !s.reminderSentAt && s.expiresAt > now && s.expiresAt - now <= hours * HOUR);
}

/** The reminder job: to be built (see the work item). */
export async function sendReminders(_saved: SavedProgress[], _clock: Clock, _mailer: Mailer): Promise<void> {
  throw new Error("not implemented");
}
