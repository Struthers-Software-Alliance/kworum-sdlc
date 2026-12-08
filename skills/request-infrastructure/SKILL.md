---
name: request-infrastructure
description: Engineer or architect. Write the Infrastructure Request for an initiative whose architecture is approved - the environments, compute, data stores, networking, security, monitoring, disaster recovery, cost and timeline it needs - from the organization's DevOps catalog, never inventing a size or a target (unknowns are TBD), with Terraform versions checked live. Opens it for DevOps review. Use when the user wants to request, plan or write up the infrastructure or environments for an initiative.
---

# Request an initiative's infrastructure

The Infrastructure Request says **what infrastructure** the approved architecture needs, picked
from the organization's DevOps catalog. DevOps reviews it for its controls (security, disaster
recovery, monitoring, cost), not for its authorship, and approves it by approving its pull
request. Merged, it is the agreed request: DevOps provisions from it.

Use only the `kw_*` tools for work items. Use git for files and branches. Obey the
repository's `CLAUDE.md`.

## 0. Preconditions

1. `kw_whoami`. Writing needs the **engineer** or **architect** role.
2. Find the initiative: `kw_query_work_items` with `types: ["initiative"]`, then
   `kw_get_work_item`.
   - **`intake` or `design`:** the architecture is not approved yet. Infrastructure follows from
     it: stop and point to `/kw:propose-architecture`.
   - **`development`:** carry on.
   - **`released` or `cancelled`:** stop.
3. The folder is the `docs/sdlc/<slug>/` reference on the item. Pull the default branch and read
   `architecture-proposal.md` there (the merged, approved one) and `initiative-summary.md`.
4. If `docs/sdlc/<slug>/infrastructure-request.md` is already on the default branch, the request
   was agreed. A change is a new pull request that edits it, with the reason in its description.

## 1. Read the standards and the setting

- `kw_standards` with `domain: "devops"`: `options` is the catalog of services per cloud and
  the environment defaults; `instructions` are the rules the request follows and what DevOps
  checks; `template`, when there is one, replaces this skill's template. Say where they came
  from (`source`).
- `.kworum/config.yml`: `environments` (the test and production environment names) and
  `stack.cloud`. No cloud there and none in the proposal: ask which, from the catalog's clouds.
- From the proposal: every component and every need it names (database, queue, files, email,
  scheduled work, external integrations), and its security and observability decisions.

## 2. Map needs to the catalog

For each need, propose the catalog's service for the cloud, with its default, and say why when
another option fits better. Show the list to the engineer and confirm it, at most four choices
at a time. A service outside the catalog is a decision of its own: record why.

## 3. Ask for the numbers, never guess them

Ask the engineer (or note who can answer) for:

- expected load: users, requests, jobs, data volume, and growth;
- per data store: retention, recovery point objective (RPO) and recovery time objective (RTO);
- per environment: what differs (size, availability, data);
- the timeline: when each environment is needed;
- any budget limit.

Anything nobody knows is `TBD`, with the question, who can answer it, and the date it is needed
in Open Questions. **A guessed number is worse than a TBD: it gets built.**

## 4. Check versions live

Never take a version from memory. Look up, today:

- Terraform: `terraform version` if it is installed, or the latest release on the Terraform
  releases page;
- each provider (for example `hashicorp/aws`, `hashicorp/azurerm`): the Terraform Registry,
  `https://registry.terraform.io/v1/providers/<namespace>/<name>`.

Record each version and the date you checked it at the end of the request.

## 5. Write the request

Write `docs/sdlc/<slug>/infrastructure-request.md` from the standards' `template` if they have
one, otherwise from [template.md](template.md), in this skill's base directory, not the
repository. Follow the standards' `instructions`.

- All sections, as `##` headings.
- Every resource names the component or decision it serves (D1…, from the proposal).
- Each environment named in the config appears, with what differs.

## 6. Check it

`kw_lint_document` with `type: "infrastructure-request"` and the `path`. Fix every error, and
list the TBD sections.

## 7. Open it for review

1. Create a branch `docs/<slug>-infrastructure` from the default branch, commit only the
   request, and push it.
2. `kw_open_pull_request` with:
   - title `Infrastructure Request: <title>`;
   - a body with the services per environment (one line each), the open questions, and
     `Initiative: <ref>`;
   - `reviewerRoles: ["devops"]`.

   If the repository has no `devops` role in `.kworum/config.yml`, say so: someone who owns the
   infrastructure should review it, and can be added as `devops`.
3. Report the pull request and what happens next: DevOps reviews it; once it is approved and
   merged, it is the agreed request, and foundation tasks can depend on it. Stop.
