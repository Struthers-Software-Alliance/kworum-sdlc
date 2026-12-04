# Architecture options

The choices a greenfield proposal picks from, and when each fits. These are the Kworum defaults:
an organization replaces them with its own standards repository (`standards.architecture` in
`.kworum/config.yml`).

**No versions here.** Every version is looked up live when the proposal is written (npm, NuGet),
and recorded with the date it was checked.

Pick one **primary stack**, then one option per concern. A choice outside this list is allowed,
but it is a decision of its own: say why the listed options do not fit.

## Stacks

| Stack | Pick it when | Hosting (see the DevOps catalog) |
|---|---|---|
| **Node.js + TypeScript, Next.js, PostgreSQL** (primary) | A web product with server-rendered pages and an API, a small team, one language front to back | AWS |
| **.NET (ASP.NET Core), PostgreSQL** (secondary) | The team works in C#, or the system integrates closely with Microsoft services (Entra ID, Office, Azure messaging) | Azure |

## Node.js + TypeScript

| Concern | Options | Default and when to choose otherwise |
|---|---|---|
| Web framework | Next.js (App Router); a plain HTTP API (Fastify) | Next.js for products with pages. Fastify for an API with no pages, or a separate service |
| Language settings | TypeScript `strict`, ES modules | Always |
| Package manager | npm; pnpm; bun | npm unless the team already uses another |
| Database access | Drizzle ORM; Kysely (query builder); Prisma | Drizzle: typed SQL close to the database. Kysely when queries are mostly hand-written. Prisma when the team knows it and the schema is simple |
| Migrations | The ORM's migrations (drizzle-kit, Prisma Migrate); plain SQL files | The ORM's own, committed, run by the deploy pipeline before the new code starts |
| Validation at the edges | Zod | Every request body, query string, environment variable and external response is parsed, not trusted |
| Authentication | Auth.js; the cloud's identity service (Amazon Cognito, Microsoft Entra ID) through OpenID Connect | An identity provider over OIDC when users come from an organization; Auth.js for a product's own users. Never store passwords yourself |
| Authorization | Role checks in one server-side module; row-level checks in queries | Deny by default; one place decides |
| Background work | A queue (Amazon SQS) and a worker; pg-boss (PostgreSQL-backed jobs) | pg-boss while volume is small and PostgreSQL is already there; a queue service when work must survive the database being busy or scale apart |
| Scheduled work | The platform's scheduler (EventBridge Scheduler) calling an endpoint or starting a task | Never an in-process timer in a web server that may run as several copies |
| Email | The cloud's email service (Amazon SES) behind one module | A local catcher (Mailpit) in development |
| Files | Object storage (Amazon S3), served through signed URLs | Never the local disk of a server |
| Caching | None; HTTP caching; a managed Redis-compatible cache | None until a measurement shows the need |
| Logging | pino, as JSON to standard output | Structured, with a request id; no personal data in logs |
| Tracing and metrics | OpenTelemetry, exported to the cloud's service | From the first deploy |
| Unit and integration tests | Vitest | Integration tests against a real PostgreSQL in a container, not mocks of the database |
| End-to-end tests | Playwright | The main journeys of each capability |
| Containers | One Dockerfile per deployable, multi-stage, running as a non-root user | Always: the same image runs in every environment |

## .NET (ASP.NET Core)

| Concern | Options | Default and when to choose otherwise |
|---|---|---|
| Web framework | ASP.NET Core: minimal APIs; MVC or Razor Pages; Blazor | Minimal APIs for an API; Razor Pages for server-rendered pages; Blazor only when the team wants C# in the browser |
| Database access | Entity Framework Core with Npgsql; Dapper | EF Core by default; Dapper for read-heavy, hand-tuned queries |
| Migrations | EF Core migrations, applied as a step of the deploy, not at application start | Always |
| Validation | FluentValidation; data annotations | FluentValidation for anything beyond required fields |
| Authentication | Microsoft Entra ID (Microsoft.Identity.Web); another OIDC provider | Entra ID for organization users |
| Background work | A hosted service with Azure Service Bus; Azure Functions | Service Bus when work must survive restarts; Functions for event-driven pieces apart from the app |
| Logging | Serilog or the built-in logger, as JSON | Structured, with a correlation id |
| Tracing and metrics | OpenTelemetry, exported to Application Insights | From the first deploy |
| Tests | xUnit; Testcontainers for PostgreSQL; Playwright for end to end | Integration tests against a real database |
| Containers | The SDK's container publishing, or a multi-stage Dockerfile | Non-root, the same image everywhere |

## Across both stacks

- **Configuration** comes from the environment (twelve-factor). Secrets come from the cloud's
  secret store at run time, never from the repository or the image.
- **One database per service.** Services do not read each other's tables.
- **APIs** are versioned from the first external consumer, and described with OpenAPI.
- **Time** is stored in UTC; money as integers in minor units or as a decimal type, never as
  floating point.
- **Feature flags**: none until a release needs to be decoupled from a deploy; then one simple
  mechanism, not one per feature.
