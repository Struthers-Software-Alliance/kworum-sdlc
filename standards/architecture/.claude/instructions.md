# Architecture instructions

Rules for an Architecture Proposal, and what the architect checks before approving it. These are
the Kworum defaults; an organization's standards repository replaces them.

## Writing the proposal

1. **Start from the options.** A greenfield proposal names its stack and one option per concern
   from `options.md`. Choosing something else is allowed: record it as a decision with the
   reason the listed options do not fit.
2. **Every capability has a home.** Each capability in the Initiative Summary (C1…) maps to at
   least one component.
3. **Versions are checked live** on the day the proposal is written: npm (`npm view <package>
   version`, and `engines`), NuGet. Record each with the date. Prefer the latest stable major
   that the rest of the stack supports, and say when you do not.
4. **Never invent.** A fact you do not have (a volume, a retention period, an integration's
   contract) is `TBD`, with the question in Open Questions and who can answer it.
5. **Infrastructure is not here.** Name what the system needs (a database, a queue, file
   storage); the infrastructure request, reviewed by DevOps, says how it is provided.
6. **Decisions carry their alternatives.** Each decision says what else was considered and why it
   lost. "We always do it this way" is not a reason; "options.md's default, and nothing here
   needs otherwise" is.

## What the architect checks

- **Security:** authentication and authorization are decided, deny by default; personal data is
  named and protected; secrets come from a secret store; threats the initiative introduces are
  listed with their mitigation.
- **Data:** the schema, its migrations and their order; retention and deletion; who owns each
  store.
- **Observability:** logs, metrics and traces from the first deploy; how a failure of each
  capability would be noticed, and by whom.
- **Operability:** the system runs as stateless copies; background and scheduled work survive a
  restart; configuration comes from the environment.
- **Testability:** the test levels each component needs; integration tests run against real
  dependencies in containers.
- **Fit:** the choices follow `options.md`, or the proposal says why not.
- **Open questions** each have someone who can answer them, and the date the answer is needed.
