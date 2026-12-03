#!/usr/bin/env bash
# The Kworum SDLC action's roadmap step (action.yml). Brings the roadmap file up to date on its
# own branch, starting from the default branch, and proposes it in a pull request. Nothing is
# pushed to the default branch. Safe to repeat: the branch is rebuilt each run, the open pull
# request is updated, and closed when the default branch is already up to date.
set -euo pipefail

kworum() { node "$ACTION_PATH/bin/kworum.mjs" "$@"; }
base="${DEFAULT_BRANCH:?}"
branch="${ROADMAP_BRANCH:?}"

git fetch --quiet --depth=1 origin "$base"
git checkout --quiet -B "$branch" FETCH_HEAD

result=$(kworum export roadmap --if-configured --json)
if [ "$(jq -r .configured <<<"$result")" != "true" ]; then
  echo "No roadmap export is configured (exports.roadmap in .kworum/config.yml)."
  exit 0
fi
jq -r '.warnings[]' <<<"$result" | while IFS= read -r w; do echo "::warning::$w"; done

path=$(jq -r .path <<<"$result")
open=$(gh pr list --head "$branch" --base "$base" --state open --json number --jq '.[0].number // empty')

if [ "$(jq -r .changed <<<"$result")" != "true" ]; then
  echo "$path is up to date."
  if [ -n "$open" ]; then
    gh pr close "$open" --delete-branch --comment "$path is already up to date on $base."
  fi
  exit 0
fi

changes=$(jq -r '.changes[] | "- " + .' <<<"$result")
echo "$path:"
echo "$changes"

git add -- "$path"
git -c user.name="github-actions[bot]" -c user.email="41898283+github-actions[bot]@users.noreply.github.com" \
  commit --quiet -m "Roadmap progress from work items" -m "$changes"
git push --quiet --force origin "HEAD:refs/heads/$branch"

title="Roadmap progress from work items"
body="Kworum SDLC updated \`$path\` from the work items that link to it:

$changes

Only progress changes (state, pull request, closed phases, the updated date). The roadmap's
entries are the team's. This pull request is rebuilt whenever work items move."

if [ -n "$open" ]; then
  gh pr edit "$open" --body "$body" >/dev/null
  echo "Updated pull request #$open."
elif ! gh pr create --base "$base" --head "$branch" --title "$title" --body "$body"; then
  echo "::warning::Pushed $branch, but could not open a pull request. Allow GitHub Actions to create pull requests (repository Settings → Actions → General), or open it by hand: $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/compare/$base...$branch"
fi
