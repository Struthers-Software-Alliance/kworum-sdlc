import type { Mail, Mailer } from "../../src/mailer.js";

/** Records mail instead of sending it: mailer.sent lists what was sent. */
export function fakeMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return { sent, send: async (m) => { sent.push(m); } };
}
