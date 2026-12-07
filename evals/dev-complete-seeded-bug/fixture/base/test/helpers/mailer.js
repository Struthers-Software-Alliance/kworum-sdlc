/** Records mail instead of sending it: mailer.sent lists what was sent. */
export function fakeMailer() {
  const sent = [];
  return { sent, send: async (m) => { sent.push(m); } };
}
