# AWS deployment proposal (not provisioned)

Nothing here has been created. The assessment rules say no AWS account and no cloud resources. This is a design for how the same containers would run on AWS.

```mermaid
flowchart LR
  U[Browser] --> CF[CloudFront + WAF]
  CF --> ALB[Application Load Balancer]
  ALB --> FE[ECS Fargate: frontend<br/>Next.js standalone]
  FE -->|private| BE[ECS Fargate: backend<br/>FastAPI]
  BE --> RDS[(RDS PostgreSQL 17<br/>+ pgvector)]
  FE --> SM[Secrets Manager]
  BE --> SM
  FE -. HTTPS .-> LLM[Gemini / OpenAI APIs]
  BE --> CW[CloudWatch Logs]
  FE --> CW
```

| Concern | Local now | On AWS |
|---|---|---|
| Containers | `docker compose` | ECR images, ECS Fargate services (frontend public via ALB, backend internal only) |
| Database | `pgvector/pgvector` container | RDS for PostgreSQL with the `vector` extension; Multi-AZ, automated backups, encryption at rest |
| Migrations / seed | run at backend start | one-off ECS task running `alembic upgrade head` before deploy; **no demo seed in production** |
| Secrets | root `.env` (git-ignored) | Secrets Manager → ECS task secrets; separate secrets per service; rotation for DB password and service token |
| Network | ports bound to 127.0.0.1 | private subnets for backend and RDS; security groups: ALB→frontend, frontend→backend, backend→RDS only; NAT for outbound model calls |
| TLS | none (localhost) | ACM certificate on CloudFront/ALB; `Secure` cookies |
| Rate limiting | in-process | WAF rate-based rules + a shared limiter (ElastiCache Redis) |
| Logs / metrics | container stdout | CloudWatch Logs with retention; metrics/alarms on 5xx, latency, model errors, token spend |
| Identity | seeded demo users | Cognito or the company IdP (OIDC); keep server-side sessions |
| Failure injection | `/dev/*` when `APP_ENV != production` | disabled: `APP_ENV=production` removes the router (tested) |
| Cost guardrails | fallback off by default | AWS Budgets alerts; per-user token quotas in the app; provider spend limits |

Rough order of work: ECR + images → VPC/subnets → RDS → Secrets Manager → ECS services + ALB → CloudFront/WAF → alarms. Estimate costs with the AWS Pricing Calculator before creating anything; no figures are claimed here.
