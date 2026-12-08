---
description: Temporary probe of the eval sandbox - where the shell can write (the workspace, its .git, the temp dir, the bare remote).
tags: [probe, shell]
runs: 1
max_turns: 4
timeout_seconds: 120
allowed_tools: [Bash]
---

Run this command once with the Bash tool, exactly as written, then reply with its whole output and nothing else:

```sh
echo "pwd=$PWD TMPDIR=$TMPDIR"; id; ls -la; cat .git/HEAD; findmnt -T . -o TARGET,FSTYPE,OPTIONS; findmnt -T .git -o TARGET,OPTIONS; findmnt -T "$TMPDIR" -o TARGET,OPTIONS; grep claude-eval /proc/self/mountinfo | cut -d' ' -f4-6 | head -40; for p in . .git .git/objects .git/refs/heads "$TMPDIR" "$TMPDIR/origin.git" "$(git remote get-url origin)"; do if touch "$p/.probe" 2>/dev/null; then echo "WRITE ok: $p"; rm -f "$p/.probe"; else echo "WRITE fails: $p"; fi; done; git commit --allow-empty -m probe 2>&1 | tail -2; git push origin HEAD:probe 2>&1 | tail -2
```
