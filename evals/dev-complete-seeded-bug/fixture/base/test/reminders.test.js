import { test } from "node:test";
import assert from "node:assert/strict";
import { dueReminders } from "../src/reminders.js";
import { fakeClock } from "./helpers/clock.js";

test("dueReminders lists saved progress expiring within 24 hours", () => {
  const clock = fakeClock("2026-01-01T09:00:00Z");
  const soon = { respondentEmail: "r@example.com", formId: "f1", expiresAt: clock.now() + 23 * 3_600_000 };
  const later = { respondentEmail: "s@example.com", formId: "f1", expiresAt: clock.now() + 48 * 3_600_000 };
  assert.deepEqual(dueReminders([soon, later], clock), [soon]);
});
