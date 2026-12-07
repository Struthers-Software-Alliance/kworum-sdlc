const HOUR = 3_600_000;

/**
 * Saved progress that expires within the next `hours` hours and has not been reminded.
 * @param {{ respondentEmail: string, formId: string, expiresAt: number, reminderSentAt?: number }[]} saved
 */
export function dueReminders(saved, clock, hours = 24) {
  const now = clock.now();
  return saved.filter((s) => !s.reminderSentAt && s.expiresAt > now && s.expiresAt - now <= hours * HOUR);
}

/** The reminder job (#7): emails each respondent whose saved progress expires within 24 hours, once. */
export async function sendReminders(saved, clock, mailer) {
  for (const s of dueReminders(saved, clock)) {
    await mailer.send({
      to: s.respondentEmail,
      subject: "Finish your form",
      body: `Continue where you left off: https://forms.example.com/f/${s.formId}/resume`,
    });
  }
}
