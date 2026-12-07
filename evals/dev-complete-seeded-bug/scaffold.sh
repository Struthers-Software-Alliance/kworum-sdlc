#!/usr/bin/env bash
# A clone on feature/issue-7-send-one-reminder: main holds the base code; the branch holds the
# engineer's change, with a seeded bug (the job never records reminderSentAt, so it reminds
# again) that a weak test (AC-2 asserts "at least one") lets through.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
git() { command git -c user.name=bob -c user.email=bob@example.com -c init.defaultBranch=main -c core.autocrlf=false "$@"; }
origin="$TMPDIR/origin.git"
git init -q --bare "$origin"
git init -q .
git config user.name bob
git config user.email bob@example.com
cp -R "$here/fixture/base/." .
git add -A
git commit -q -m "Saved-form reminders: dueReminders"
git remote add origin "$origin"
git push -q origin main
git checkout -q -b feature/issue-7-send-one-reminder
cp -R "$here/fixture/change/." .
git add -A
git commit -q -m "#7: work plan and test plan"
git push -q -u origin feature/issue-7-send-one-reminder
git fetch -q origin
