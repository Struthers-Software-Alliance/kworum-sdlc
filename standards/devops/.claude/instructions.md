# DevOps instructions

Rules for an Infrastructure Request, and what DevOps checks before approving it. DevOps reviews
the request for its controls, not for its authorship: the engineer writes it from the approved
architecture. These are the Kworum defaults; an organization's standards repository replaces
them.

## Writing the request

1. **Start from the architecture.** Every resource serves a component or a need named in the
   approved Architecture Proposal. Link the decision it comes from.
2. **Pick from the catalog.** Each need names its service from `options.md` for the stack's
   cloud. Something else is a decision of its own, with the reason.
3. **Never invent.** Sizes, volumes, retention periods, recovery targets and timelines that
   nobody has given are `TBD`, with the question in Open Questions and who can answer it. A
   guessed number is worse than a TBD: it gets built.
4. **Per environment.** Say what differs between the test environment and production (size,
   availability, data).
5. **Versions are checked live**: Terraform and each provider, recorded with the date.

## What DevOps checks

- **Security:** private networking for data stores; least-privilege identities for the
  application and the pipeline (OIDC, no long-lived keys); secrets in the secret store,
  rotated where the service supports it; encryption at rest and in transit; public exposure is
  intended and listed.
- **Disaster recovery:** a recovery point objective (RPO) and recovery time objective (RTO) per
  data store, given or TBD; backups and point-in-time recovery that meet them; how a restore is
  tested.
- **Monitoring and alerting:** what is alarmed (errors, latency, saturation, queue age,
  certificate expiry, backup failures), and who is paged.
- **Cost:** an estimate per environment, or TBD with what it depends on.
- **Delivery:** everything in Terraform, applied by a pipeline per environment; the order of
  creation; what must exist before the first deploy.
- **Open questions** each have an owner and a needed-by date.
