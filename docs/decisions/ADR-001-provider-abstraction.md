# ADR-001: Backend-neutral core with pluggable providers

- **Status:** Accepted
- **Date:** 2026-12-03

## Context

The product must work with GitHub first and Azure DevOps later, and teams may pair one backend's
tracker with another backend's code hosting (Azure Boards + GitHub is common). Skills are prompts.
If they call `gh` or `az`, or reason about labels and tags, every skill would need rewriting per
backend, and the gate rules would live in prose that agents can ignore.

## Decision

1. **A domain model in `@kworum-sdlc/core`.** Work items, states, flags, owners, links and events, with no backend concepts.
2. **Two provider interfaces.** `TrackerProvider` (work items) and `RepoProvider` (branches, PRs, deployments). They store and retrieve; they never decide.
3. **`SdlcService` owns every rule.** Gate transitions (`config/gates.yml`), role checks, preconditions, the separation-of-duties policy, owner hand-offs and audit comments all live there.
4. **Two front doors, one service.** The `kworum` MCP server (for agents) and the `kworum` CLI (for people, hooks and CI) both call `SdlcService`. Choosing a different door cannot skip a gate.
5. **Skills use only `kworum_*` MCP tools.** They never use the vendor CLIs or the vendor MCP servers.
6. **One conformance suite** (`@kworum-sdlc/conformance`) that every provider must pass.
7. **An in-memory provider from day one.** It is a second implementation that keeps the interface honest while Azure DevOps waits (plan Phase 7). It also lets people develop skills without touching a real tracker.

## Consequences

- Adding a backend means implementing two interfaces and passing the conformance suite. No skill changes.
- Behavior that only one backend offers (e.g. GitHub sub-issues) is used only as a *mirror* of domain data, never as the source of truth.
- Rules have one implementation, so the server-side CI checks (plan Phase 4) and the agents cannot disagree.
- The interface is shaped by two implementations, not one. Some Azure DevOps details (HTML fields, WIQL, custom states) may still force small interface changes in Phase 7. The mapping is already designed ([backend-abstraction.md §4](../backend-abstraction.md#4-mapping)) to keep this small.
