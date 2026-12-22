# Sample Microservice

![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-4-000000?logo=express&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-multi--stage-2496ED?logo=docker&logoColor=white)
![GHCR](https://img.shields.io/badge/Registry-GHCR-181717?logo=github&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/CI%2FCD-GitHub%20Actions-2088FF?logo=githubactions&logoColor=white)
![Trivy](https://img.shields.io/badge/Security-Trivy-1904DA?logo=aqua&logoColor=white)
![Prometheus](https://img.shields.io/badge/Metrics-Prometheus-E6522C?logo=prometheus&logoColor=white)

The application layer of my **Production-Grade GitOps Platform**: a small, stateless Node.js / Express API instrumented for Prometheus, packaged as a non-root container, and shipped to Kubernetes through a fully automated GitOps pipeline.

> Part of a 3-repository project:
> | Repository | Role |
> |---|---|
> | **sample-microservice** (this repo) | Application code, tests, Dockerfile, CI/CD pipeline |
> | [Gitops-Platform-Config](https://github.com/SalaheddinE-ai/Gitops-Platform-Config) | Kubernetes manifests, Kustomize overlays, ArgoCD Applications |
> | [Production-Grade-GitOps-Platform](https://github.com/SalaheddinE-ai/Production-Grade-GitOps-Platform) | Project documentation, architecture and validation evidence |

---

## Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/` | Application name, version and status |
| `GET` | `/health` | Health check used by Kubernetes startup, readiness and liveness probes |
| `GET` | `/metrics` | Prometheus metrics: Node.js runtime metrics, `http_requests_total` and the `http_request_duration_seconds` histogram (`{method,route,status}`) |
| `GET` | `/simulate/error?rate=0.5&minutes=10` | **Only with `FAULT_INJECTION=true` (dev).** Makes a share of user requests fail with 500, for the alerting demo |
| `GET` | `/simulate/latency?ms=500&minutes=10` | **Only with `FAULT_INJECTION=true`.** Adds latency to user requests |
| `GET` | `/simulate/reset` | **Only with `FAULT_INJECTION=true`.** Stops injected faults |

```json
GET /
{ "application": "sample-microservice", "version": "1.0.0", "status": "running" }
```

## Observability

- **Metrics:** `http_requests_total` feeds the availability SLI, the
  `http_request_duration_seconds` histogram (bucket `le="0.3"`) the latency SLI.
  Unknown paths are counted as `route="unmatched"` so a scan cannot create one
  time series per URL.
- **Logs:** one JSON object per line on stdout, with pino-style numeric levels
  (30 info, 40 warn, 50 error) and a `requestId` that is also returned in the
  `x-request-id` header. Probes and scrapes are not logged.
- SLOs, alerts and dashboards are defined in the
  [GitOps repository](https://github.com/SalaheddinE-ai/Gitops-Platform-Config/blob/main/docs/slo.md).

## Supply chain security

Every image published from `main` is:

1. **Described:** a CycloneDX SBOM is generated with Syft (also on pull
   requests, as a build artifact).
2. **Signed:** Cosign keyless signing with the workflow's GitHub OIDC identity.
   No signing key exists, so none can leak; the signature is logged in the public
   Rekor transparency log.
3. **Attested:** the SBOM is attached to the digest as a signed attestation.

Kyverno in the cluster only admits this image when the signature and the SBOM
attestation come from `.github/workflows/ci.yml` on `main` of this repository.

Verify by hand:

```bash
IMAGE=ghcr.io/salaheddine-ai/sample-microservice@sha256:<digest>
ID=https://github.com/SalaheddinE-ai/Sample-Microservice/.github/workflows/ci.yml@refs/heads/main
cosign verify "$IMAGE" --certificate-identity "$ID" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
cosign verify-attestation "$IMAGE" --type cyclonedx --certificate-identity "$ID" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  | jq -r .payload | base64 -d | jq '.predicate.components | length'
```

## Delivery pipeline

```mermaid
flowchart LR
    Dev["git push / PR"] --> T["Job 1<br/>npm ci · tests<br/>Trivy FS scan"]
    T -->|main only| B["Job 2<br/>Docker build & push<br/>ghcr.io · Trivy image scan"]
    B -->|image digest| G["Job 3<br/>Pull Request on<br/>Gitops-Platform-Config"]
    G -->|review & merge| A["ArgoCD sync<br/>dev · staging · prod"]
```

The workflow ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs on every push and pull request to `main`:

1. **Test & scan** – installs dependencies with `npm ci`, runs the test suite (`node --test`) and a Trivy filesystem scan (CRITICAL/HIGH).
2. **Build & publish** *(push to `main` only)* – builds the image with Buildx and pushes it to **GitHub Container Registry** with two tags (`sha-<commit>` and `latest`), then scans the published image with Trivy.
3. **GitOps update** *(push to `main` only)* – checks out `Gitops-Platform-Config`, pins `base/deployment.yaml` to the new **immutable image digest** (`@sha256:…`) and opens a pull request. Merging it lets ArgoCD roll the new version out.

Pinning by digest instead of a mutable tag guarantees that what was tested and scanned is exactly what runs in the cluster.

**Required secret:** `GITOPS_TOKEN` – a personal access token with write access to `Gitops-Platform-Config` (contents + pull requests).

## Run locally

```bash
# Node.js ≥ 18 (CI and the image use Node 24)
npm ci
npm start          # http://localhost:3000
npm test           # node:test suite
```

With Docker:

```bash
docker build -t sample-microservice .
docker run --rm -p 3000:3000 sample-microservice
curl localhost:3000/health
```

Or pull the published image:

```bash
docker pull ghcr.io/salaheddine-ai/sample-microservice:latest
```

## Container image

- **Multi-stage build** on `node:24-alpine`: dependencies are installed in a builder stage with `npm ci --omit=dev`, only runtime files are copied to the final stage.
- Runs as the unprivileged **`node`** user.
- `NODE_ENV=production`, listens on `0.0.0.0:${PORT:-3000}`.

## Project structure

```
.
├── src/index.js              # Express app, routes, metrics, fault injection
├── src/logger.js             # JSON logger (stdout)
├── tests/app.test.js         # Endpoint and metrics tests (node:test + fetch)
├── tests/fault-injection.test.js
├── Dockerfile                # Multi-stage, non-root production image
├── .github/workflows/ci.yml  # Test → build/scan/push → GitOps PR
└── docs/architecture.md      # Service architecture notes
```

## Tech stack

Node.js · Express · prom-client · Docker · GitHub Actions · GitHub Container Registry · Trivy · Kubernetes · ArgoCD

## What I built

Compared with the original project this repo started from:

- Wrote the endpoint test suite (`tests/app.test.js`) and made the app importable for testing.
- Hardened the Dockerfile: Node 18 → 24 Alpine, production-only dependencies (`--omit=dev`), `NODE_ENV=production`, non-root `node` user.
- Migrated image publishing from Docker Hub to **GHCR** using `GITHUB_TOKEN`.
- Made the Trivy image scan target the exact published **digest** rather than a tag.
- Built the job that pins the new digest in `Gitops-Platform-Config` and opens a pull request automatically.
- Patched a vulnerable transitive dependency (`qs`) through npm `overrides`.

## Author

**Salaheddine ES-AISSI ELISMAILI** – Engineering student, ENSA El Jadida
[GitHub](https://github.com/SalaheddinE-ai) · [LinkedIn](https://www.linkedin.com/in/salaheddine-es-aissi-elismaili/)

## Acknowledgements

This project started from the open-source work of [Philip Oludolamu (Holuphilix)](https://github.com/Holuphilix/Sample-Microservice) and was extended with GHCR publishing, digest pinning and automated GitOps pull requests.

## Dashboard

`GET /dashboard` serves a live operations page for this pod, refreshed every 2 s from `GET /dashboard/data`:

- light and dark themes (toggle in the header, remembered per browser; follows the system setting by default) and a smiling snail logo;
- identity: environment (`POD_NAMESPACE`), version, commit (`GIT_SHA`, set by the CI), pod and node (`NODE_NAME`), with a health badge;
- KPIs: throughput, availability, p50/p95/p99 latency and error-budget burn rate, each with a sparkline;
- a 2-minute chart (traffic, 5xx errors, p95 latency against the 300 ms SLO) with hover details;
- SLO gauges over 5 minutes (availability 99.5 %, latency 95 % ≤ 300 ms) and error budget consumed;
- the 30 most recent requests (status, duration, request id) and per-route statistics;
- Node.js process health: CPU, memory, heap, event-loop lag, uptime;
- a traffic generator (1–20 requests/s) and, in dev only (`FAULT_INJECTION=true`), error and latency injection with adjustable rate, delay and duration.

The figures cover this pod over the last 10 minutes; Prometheus and Grafana keep the cluster-wide, long-term view. Dashboard polling is excluded from metrics, logs, counters and fault injection.

```bash
kubectl -n dev port-forward svc/sample-microservice 3001:80
# http://localhost:3001/dashboard
```
