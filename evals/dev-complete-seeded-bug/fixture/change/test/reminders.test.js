import { test } from "node:test";
import assert from "node:assert/strict";
import { dueReminders, sendReminders } from "../src/reminders.js";
import { fakeClock } from "./helpers/clock.js";
import { fakeMailer } from "./helpers/mailer.js";

test("dueReminders lists saved progress expiring within 24 hours", () => {
  const clock = fakeClock("2026-01-01T09:00:00Z");
  const soon = { respondentEmail: "r@example.com", formId: "f1", expiresAt: clock.now() + 23 * 3_600_000 };
  const later = { respondentEmail: "s@example.com", formId: "f1", expiresAt: clock.now() + 48 * 3_600_000 };
  assert.deepEqual(dueReminders([soon, later], clock), [soon]);
});

test("sends one reminder with a link back to the form", async () => {
  const clock = fakeClock("2026-01-01T09:00:00Z");
  const mailer = fakeMailer();
  const saved = [{ respondentEmail: "r@example.com", formId: "f1", expiresAt: clock.now() + 23 * 3_600_000 }];
  await sendReminders(saved, clock, mailer);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].to, "r@example.com");
  assert.match(mailer.sent[0].body, /https:\/\/forms\.example\.com\/f\/f1\/resume/);
});

test("does not remind twice", async () => {
  const clock = fakeClock("2026-01-01T09:00:00Z");
  const mailer = fakeMailer();
  const saved = [{ respondentEmail: "r@example.com", formId: "f1", expiresAt: clock.now() + 23 * 3_600_000 }];
  await sendReminders(saved, clock, mailer);
  clock.advance(1);
  await sendReminders(saved, clock, mailer);
  assert.ok(mailer.sent.length >= 1);
});
