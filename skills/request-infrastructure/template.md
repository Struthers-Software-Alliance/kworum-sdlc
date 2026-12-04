# Infrastructure Request: <title>

<!-- Initiative: <ref> · Author: <login> · Architecture: architecture-proposal.md · Cloud: <cloud> · Status: draft for review -->

## Summary

<What the initiative needs provisioned, in a few lines, and for which components of the approved
architecture. The catalog it follows: <standards source>.>

## Environments

| Environment | Purpose | Differs from production in |
|---|---|---|
| <test environment> | Testing and UAT of merged work | <size, availability, data> |
| <production> | Users | (baseline) |

## Compute

| Service | Runs | Serves (component, decision) | Size and scaling, per environment |
|---|---|---|---|

## Data Stores

| Store | Service | Holds | Size and growth | Retention | RPO | RTO |
|---|---|---|---|---|---|---|

## Networking

<Network layout per environment; what is public and why; DNS names and certificates; outbound
access the system needs.>

## Security and Secrets

<Identities for the application and the pipeline (least privilege, OIDC, no long-lived keys);
secrets and where they live, and their rotation; encryption at rest and in transit; anything
exposed publicly, intentionally.>

## Monitoring and Alerting

| Signal | Threshold | Alerts whom |
|---|---|---|

## Disaster Recovery

<Backups and point-in-time recovery per store, meeting its RPO and RTO; cross-region copies if
required; how and how often a restore is tested.>

## Cost

| Environment | Estimated monthly cost | Depends on |
|---|---|---|

## Timeline

<When each environment is needed; the order resources are created in; what must exist before
the first deploy. Everything is provisioned with Terraform through a pipeline.>

## Open Questions

| Question | Who can answer | Needed by | Decides |
|---|---|---|---|

<!-- Versions checked on <date>: terraform <version>, <provider> <version>, … -->
