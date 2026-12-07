#!/usr/bin/env bash
# A clone whose origin/main holds the merged validation report of #1.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
git() { command git -c user.name=bob -c user.email=bob@example.com -c init.defaultBranch=main -c core.autocrlf=false "$@"; }
origin="$TMPDIR/origin.git"
git init -q --bare "$origin"
git init -q .
cp -R "$here/fixture/." .
git add -A
git commit -q -m "#1: Remind respondents to finish a saved form (#14)"
git remote add origin "$origin"
git push -q origin main
git fetch -q origin
