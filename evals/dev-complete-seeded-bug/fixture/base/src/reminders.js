const HOUR = 3_600_000;

/**
 * Saved progress that expires within the next `hours` hours and has not been reminded.
 * @param {{ respondentEmail: string, formId: string, expiresAt: number, reminderSentAt?: number }[]} saved
 */
export function dueReminders(saved, clock, hours = 24) {
  const now = clock.now();
  return saved.filter((s) => !s.reminderSentAt && s.expiresAt > now && s.expiresAt - now <= hours * HOUR);
}

/** The reminder job: to be built (#7). */
export async function sendReminders(_saved, _clock, _mailer) {
  throw new Error("not implemented");
}
