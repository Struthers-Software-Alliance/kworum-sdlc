#!/usr/bin/env bash
# The Kworum SDLC action's dashboard step (action.yml, ADR-015). Writes the dashboard to the
# run's summary page. With exports.dashboard in .kworum/config.yml, also keeps it as a file on a
# branch of its own: one commit, replaced each run, for a site such as GitHub Pages to serve.
# Nothing is pushed to the default branch, and the checkout the other steps use is not touched.
set -euo pipefail

kw() { node "$ACTION_PATH/bin/kw.mjs" "$@"; }

result=$(kw export dashboard --if-configured --json)
if [ "$(jq -r .configured <<<"$result")" != "true" ]; then
  kw dashboard >> "$GITHUB_STEP_SUMMARY"
  echo "The dashboard is on this run's summary page. To keep it on a branch as well, set exports.dashboard in .kworum/config.yml."
  exit 0
fi

jq -r .markdown <<<"$result" >> "$GITHUB_STEP_SUMMARY"
branch=$(jq -r .branch <<<"$result")
path=$(jq -r .path <<<"$result")

# A separate worktree, so the files of the repository's own checkout stay as they are.
dir=$(mktemp -d)
trap 'git worktree remove --force "$dir" >/dev/null 2>&1 || true' EXIT
git worktree add --quiet --detach "$dir"
cd "$dir"
git switch --quiet --orphan "kworum-dashboard-$$" # an empty tree: only the dashboard file
mkdir -p "$(dirname "$path")"
jq -r .markdown <<<"$result" > "$path"
git add -- "$path"
git -c user.name="github-actions[bot]" -c user.email="41898283+github-actions[bot]@users.noreply.github.com" \
  commit --quiet -m "SDLC dashboard"
git push --quiet --force origin "HEAD:refs/heads/$branch"
echo "Pushed the dashboard to $branch ($path)."
