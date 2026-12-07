# Kworum SDLC

A product: an agentic SDLC that any team can adopt (Claude Code plugin + backend-neutral core).
Read `docs/plan.md` (decisions D1–D16, phases) and `docs/decisions/` before changing design.

## Commands

- `npm install`, `npm run build` (`tsc -b`), `npm test` (vitest; tests run from `src` via aliases).
- `npm run bundle` after any code change: the plugin and the action run the committed `bin/`, and CI checks it.
- Live GitHub conformance (creates issues): `KWORUM_GITHUB_SANDBOX=owner/repo npx vitest run packages/provider-github/test/conformance.live.test.ts`.

## Rules

- **Product, not a tool (D13).** No team-, person- or repo-specific names, defaults or special
  cases in code, config defaults, skills or tests. Pilot needs become general extension points.
  Tests use generic personas (alice, bob, carol).
- **Backend-neutral.** `packages/core` and `skills/` never mention GitHub/ADO concepts (labels,
  tags, `gh`, `az`). Backend specifics live only in `packages/provider-*`.
- **Rules live in the core.** Gate logic belongs in `config/gates.yml` + `packages/core`
  (`SdlcService`, `GateEngine`, `checks.ts`), never in a provider, the MCP server or a prompt.
- **Every provider passes `@kworum-sdlc/conformance`.** Add a conformance case when adding provider
  behavior, and keep `provider-memory` in step.
- **Refusals are actionable.** Reasons say what is wrong and what to do; tests assert the text.
- ESM with NodeNext resolution: relative imports end in `.js`.
- Work on a branch; never push to `main`.
- **Changes people notice go in `CHANGELOG.md`** under `## Unreleased`, in the same pull request.
  Releases are made with `node scripts/release.mjs <version>` ([docs/releasing.md](docs/releasing.md)).
