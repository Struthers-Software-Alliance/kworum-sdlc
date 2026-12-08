#!/usr/bin/env bash
# Temporary: a repository like dev-complete's, to see where the sandbox lets the shell write.
set -euo pipefail
git() { command git -c user.name=bob -c user.email=bob@example.com -c init.defaultBranch=main "$@"; }
origin="$TMPDIR/origin.git"
git init -q --bare "$origin"
git init -q .
echo probe > README.md
git add -A
git commit -q -m probe
git remote add origin "$origin"
git push -q origin main
