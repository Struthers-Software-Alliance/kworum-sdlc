# ADR-014: one tracker, several code repositories

**Status:** accepted (2026-12-07)

## Context

Many products are built in more than one repository: a web front end, an API, a mobile app, the
infrastructure. Their work is planned once. An initiative's features are built across the
repositories, and some features need changes in two of them.

Kworum could already keep the work items in a different repository from the code (`repo.github`
apart from `tracker.github`), but only for one code repository, and not well:

- each repository had its own copy of the roles, the policy and the workflow. Every repository's
  automation moves the same items, so an item moved by whichever copy ran, and the copies drift;
- the GitHub provider took a pull request and its work item to be in the same repository. A
  `Closes #12` in the API's pull request means the API's issue 12, and an item's pull requests
  were looked up in the item's own repository only;
- a deployment of one repository released every item whose change it included, even one with a
  change in another repository that had not shipped yet;
- the views that list an item's pull requests (an item, the review queue, the audit, the
  roadmap) saw one repository.

Phase 7, item 8, asks for one tracker serving several code repositories: an initiative's items
built across them, pull requests linked from any of them, and pr-validate in each reading the
tracker's configuration.

## Decision

1. **A home and its code repositories.** One repository is the product's home. Its `.kworum/`
   holds the configuration every repository shares: the tracker, roles, policy, project,
   standards, the workflow (`gates.yml`) and the document types (`documents.yml`). Its stage
   documents are there too. Its `repositories` lists the product's other code repositories. A
   code repository's `.kworum/config.yml` names its home with `extends`, as
   `<backend>:<name>` (`github:my-org/shop`) or a folder, and holds only what is its own:
   - `repo`, which must name the repository itself;
   - `stack`, `context` and `exports`;
   - and, to differ from the home's, `environments`, `release` and `policy.prValidate`.

   Anything else in it is refused, as is a `gates.yml` or `documents.yml` of its own. The
   refusal names the setting and says to change it in the home. A home cannot itself extend
   another.

   The rules are not merged from both places: an item must move by the same rules whichever
   repository's automation moves it.

2. **Read at run time.** Each run reads the home's `.kworum/config.yml`, `gates.yml` and
   `documents.yml` from the home's default branch, once. A change to the home applies to every
   repository on its next run, and there are no copies to keep in step.

3. **References across repositories.** A pull request in a code repository names its items by
   their full reference. On GitHub that is `Closes my-org/shop#12`, which GitHub also closes on
   merge. `kw_open_pull_request` writes it. A bare `#12` there is the code repository's own
   issue, not a work item, and pr-validate's refusal shows the form to write. A pull request in
   a repository other than the tracker's is shown with its repository (`my-org/shop-api#5`).

4. **The core sees every repository.** The runtime gives the core one repository set: the
   repository it runs in, and the product's others (the home, and the home's `repositories`).
   - An item's pull requests are looked up in all of them, for the item's views, the review
     queue, the merge sweep, the audit and the roadmap.
   - Branches, new pull requests and deployments belong to the repository it runs in.
   - A pull request is reviewed and read in its own repository.
   - A stage document is read from the first repository that has it on its default branch: this
     one, then the home, then the others in order. Initiative documents are in the home, and an
     item's design and validation report are in the repository that builds it.

   The core does not know the backends. The set is made of `RepoProvider`s, and the memory
   backend takes a folder as a repository, so all of this can be tried and tested without a
   hosting service.

5. **An item built in several repositories is released when all of them have shipped it.** A
   deployment or tag releases what it includes, as before, for an item whose merged changes are
   all in that repository. For an item with merged changes in other repositories, the release
   records on the item that this repository shipped its change. The item is released by the
   release that ships the last of its changes, in that release's version. Until then, the item
   says which pull requests are still to ship. `kw release` (manual) releases each item whose UAT
   passed, as before.

6. **Each repository's automation does its own part.** A code repository's workflow validates
   its pull requests and acts on its merges, deployments and tags. The home's workflow does the
   rest once for the product: triage, comment commands, the gate check, reminders, the digest,
   the dashboard and the project board. `kw adopt --extends <home>` writes a code repository's
   configuration and workflow, and `kw doctor` checks that the home can be read and lists the
   repository.

7. **One token for the product.** A workflow's own token reaches only its own repository. The
   product's other repositories are reached with the secret `KWORUM_TOKEN`, which the generated
   workflow passes to the action as `product-token`:
   - from a code repository, the home's issues (read and write) and files;
   - from any repository, the other code repositories' pull requests and files.

   Without it, a run that needs another repository fails, and the error says how to make the
   token. From a terminal, the person's own sign-in reaches every repository they can.

## Consequences

- A product in several repositories is planned, tracked and released as one, with its rules in
  one place.
- A code repository's automation depends on its home being readable. A broken home
  configuration stops every repository's runs until it is fixed. `kw doctor` in the home catches
  most such problems before they merge.
- Every run reads the home's files: three small requests.
- The merge sweep and the item views read every repository's pull requests, so they cost a few
  more requests per repository.
- The token must be made and renewed by a person or an app, like the project board's (ADR-016).
- A repository missing from the home's `repositories` is not seen by the others. An item with a
  change there could then be released before that change ships. `kw doctor` in the code
  repository reports it.
