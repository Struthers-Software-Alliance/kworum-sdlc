# DevOps catalog

The services an infrastructure request picks from, per cloud, and when each fits. These are the
Kworum defaults; an organization replaces them with its own standards repository
(`standards.devops` in `.kworum/config.yml`).

Everything is provisioned with **Terraform**, from the repository or the organization's
infrastructure repository, through a pipeline. Nothing is created by hand in a console.
Versions of Terraform and of its providers are looked up live when the request is written.

Confirm each service's availability, quotas and pricing in the chosen region and account
before the request is approved: catalogs age.

## AWS (primary stack: Node.js + Next.js + PostgreSQL)

| Need | Options | Default and when to choose otherwise |
|---|---|---|
| Run containers | ECS on Fargate behind an Application Load Balancer; App Runner | ECS Fargate. App Runner only for a single small web service with no private networking needs, if it is offered to the account |
| Relational database | RDS for PostgreSQL; Aurora PostgreSQL | RDS, Multi-AZ in production. Aurora when read replicas, fast failover or storage growth are needed |
| Secrets | Secrets Manager; Systems Manager Parameter Store (SecureString) | Secrets Manager for credentials that rotate; Parameter Store for configuration |
| Queues and events | SQS; EventBridge | SQS for work queues, with a dead-letter queue; EventBridge for events between systems |
| Scheduled work | EventBridge Scheduler | Always over cron on a server |
| Files | S3, private, with signed URLs; CloudFront in front for public assets | Block public access on every bucket |
| Email | SES, with a verified domain (SPF, DKIM, DMARC) | Production access requested early: it takes time |
| DNS and certificates | Route 53; ACM | ACM certificates, renewed automatically |
| Logs, metrics, alarms | CloudWatch Logs, metrics and alarms; X-Ray or the OpenTelemetry collector for traces | Alarms go to the on-call channel through SNS |
| Network | A VPC per environment: public subnets for load balancers, private subnets for tasks and databases, NAT for outbound | No database reachable from the internet |
| Container images | ECR, with scanning on push | Images are immutable and tagged with the commit |
| Identity for pipelines | GitHub Actions OIDC to an IAM role per environment | No long-lived access keys |
| Backups | RDS automated backups with point-in-time recovery; AWS Backup for cross-region copies | Retention set per environment |

## Azure (secondary stack: .NET + PostgreSQL)

| Need | Options | Default and when to choose otherwise |
|---|---|---|
| Run containers | Azure Container Apps; App Service (Linux, containers or code) | Container Apps for services and workers; App Service for a single web app the team already runs there |
| Relational database | Azure Database for PostgreSQL (Flexible Server) | Zone-redundant high availability in production |
| Secrets | Key Vault, read through managed identities | No connection strings in app settings |
| Queues and events | Service Bus; Event Grid | Service Bus for work queues with dead-lettering; Event Grid for events |
| Scheduled work | Container Apps jobs; Azure Functions timer triggers | A job, not a timer inside a web app |
| Files | Blob Storage, private, with SAS URLs; Front Door for public assets | No anonymous access |
| Email | Azure Communication Services Email | A verified domain |
| DNS and certificates | Azure DNS; managed certificates | Renewed automatically |
| Logs, metrics, alerts | Application Insights and Log Analytics; Azure Monitor alerts | Alerts go to the on-call channel through an action group |
| Network | A virtual network per environment, with private endpoints for the database and Key Vault | No database reachable from the internet |
| Container images | Azure Container Registry | Tagged with the commit |
| Identity for pipelines | GitHub Actions OIDC (workload identity federation) to a managed identity per environment | No client secrets |
| Backups | The database's automated backups with point-in-time restore; geo-redundant backup in production | Retention set per environment |

## Environments

| Environment | Purpose | Defaults |
|---|---|---|
| `staging` (the test environment) | Testing and UAT of merged work | Smaller instances; production-like configuration; synthetic or anonymized data only |
| `production` | Users | High availability; backups with point-in-time recovery; alarms paged to on-call |

Preview environments per pull request are optional, and need their own cost limit.
