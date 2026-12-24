# Security Documentation Index

Single entry point for Verixa's security architecture, controls, threat models, and operational runbooks across Phases 04–15. Keeping every security document discoverable from one index prevents threat models from silently rotting unreviewed.

## Security Guides & Threat Models

| Document                                                                   | Summary                                                                             |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [api-key-authentication.md](api-key-authentication.md)                     | Machine-to-machine API key format, prefixing, hashing, and rotation rules.          |
| [api-transport-security.md](api-transport-security.md)                     | TLS, HSTS, and transport-layer enforcement for API endpoints.                       |
| [asvs-self-assessment.md](asvs-self-assessment.md)                         | OWASP ASVS verification checklist mapped to Verixa controls.                        |
| [audit-log-integrity.md](audit-log-integrity.md)                           | Hash-chained append-only audit log design and external anchoring.                   |
| [authentication-flows.md](authentication-flows.md)                         | Constant-shape error handling and timing-safe password/SSO login flows.             |
| [authorization-model.md](authorization-model.md)                           | Hybrid RBAC/ABAC evaluation model and least-privilege defaults.                     |
| [brute-force-protection.md](brute-force-protection.md)                     | Lockout thresholds, exponential backoff, and credential stuffing mitigations.       |
| [container-hardening.md](container-hardening.md)                           | Non-root container images, minimal base layers, and runtime restrictions.           |
| [cors-policy.md](cors-policy.md)                                           | Strict origin allowlisting and credentialed CORS boundary rules.                    |
| [dependency-scanning.md](dependency-scanning.md)                           | Lockfile integrity checks, vulnerability scanning, and supply-chain gates.          |
| [http-security-headers.md](http-security-headers.md)                       | CSP, `X-Frame-Options`, referrer, and content-type sniffing headers.                |
| [security-incident-response.md](../runbooks/security-incident-response.md) | Triage, containment, key revocation, and post-incident review steps.                |
| [injection-hardening.md](injection-hardening.md)                           | Parameterized Prisma queries, Zod validation, and formula-injection neutralization. |
| [malware-scan.md](malware-scan.md)                                         | CI malware-indicator scanning gates for PRs and dependencies.                       |
| [mfa-design.md](mfa-design.md)                                             | TOTP/WebAuthn enrollment, recovery codes, and step-up verification design.          |
| [multi-tenancy.md](multi-tenancy.md)                                       | Organization-scoped tenant isolation and cross-tenant boundary enforcement.         |
| [password-storage.md](password-storage.md)                                 | Argon2id parameters, peppering, and timing-safe password verification.              |
| [pen-test-checklist.md](pen-test-checklist.md)                             | Pre-release penetration testing scope and manual verification checklist.            |
| [pen-test-findings-2026.md](pen-test-findings-2026.md)                     | Recorded 2026 penetration test findings, fixes, and verification status.            |
| [policy-cache.md](policy-cache.md)                                         | Invalidation and consistency guarantees for cached authorization policies.          |
| [policy-dsl-grammar.md](policy-dsl-grammar.md)                             | Formal grammar and safety bounds for ABAC policy expressions.                       |
| [preview-environment-isolation.md](preview-environment-isolation.md)       | Ephemeral preview database/secret isolation from production data.                   |
| [rbac-design.md](rbac-design.md)                                           | Role hierarchy, permission grants, and organization-scoped RBAC rules.              |
| [sbom.md](sbom.md)                                                         | CycloneDX SBOM generation and release artifact provenance.                          |
| [secure-cookies.md](secure-cookies.md)                                     | `HttpOnly`, `Secure`, `SameSite`, and `__Host-` cookie invariants.                  |
| [static-analysis.md](static-analysis.md)                                   | ESLint security rules, TypeScript strictness, and CI static gates.                  |
| [stellar-key-management.md](stellar-key-management.md)                     | Ed25519 key custody, signing boundaries, and secret handling.                       |
| [threat-model-abac.md](threat-model-abac.md)                               | STRIDE threat model for ABAC policy authoring and evaluation.                       |
| [threat-model-audit.md](threat-model-audit.md)                             | STRIDE threat model for append-only audit logging and chain tampering.              |
| [threat-model-credentials.md](threat-model-credentials.md)                 | STRIDE threat model for password storage, reset, and credential lifecycle.          |
| [threat-model-governance.md](threat-model-governance.md)                   | STRIDE threat model for administrative governance and policy changes.               |
| [threat-model-infrastructure.md](threat-model-infrastructure.md)           | STRIDE threat model for Postgres, Redis, containers, and deployment infra.          |
| [threat-model-notifications.md](threat-model-notifications.md)             | STRIDE threat model for email/webhook delivery and template injection.              |
| [threat-model-rate-limiting.md](threat-model-rate-limiting.md)             | STRIDE threat model for brute force, botnets, timing enumeration, and bypasses.     |
| [threat-model-rest-api.md](threat-model-rest-api.md)                       | STRIDE threat model for REST endpoints, input validation, and error leakage.        |
| [threat-model-sessions.md](threat-model-sessions.md)                       | STRIDE threat model for session tokens, fixation, and revocation.                   |
| [threat-model-template.md](threat-model-template.md)                       | Standard STRIDE template used for authoring new Verixa threat models.               |
| [threat-model-verification.md](threat-model-verification.md)               | STRIDE threat model for identity verification workflows and evidence review.        |
| [threat-register.md](threat-register.md)                                   | Cross-cutting register tracking active threats, owners, and mitigations.            |
| [tls-enforcement.md](tls-enforcement.md)                                   | Certificate validation, minimum TLS versions, and internal transport rules.         |
| [token-design.md](token-design.md)                                         | Access/refresh token structure, claims, expiry, and signing algorithms.             |
| [token-storage.md](token-storage.md)                                       | Client and server-side token storage, hashing, and revocation guarantees.           |

## Consolidated STRIDE Coverage Matrix

| STRIDE Category            | Primary Threat Models                                                                                                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spoofing**               | [threat-model-credentials.md](threat-model-credentials.md), [threat-model-sessions.md](threat-model-sessions.md), [threat-model-rate-limiting.md](threat-model-rate-limiting.md), [threat-model-verification.md](threat-model-verification.md) |
| **Tampering**              | [threat-model-audit.md](threat-model-audit.md), [threat-model-abac.md](threat-model-abac.md), [threat-model-infrastructure.md](threat-model-infrastructure.md), [threat-model-rest-api.md](threat-model-rest-api.md)                           |
| **Repudiation**            | [threat-model-audit.md](threat-model-audit.md), [threat-model-rate-limiting.md](threat-model-rate-limiting.md), [threat-model-governance.md](threat-model-governance.md)                                                                       |
| **Information Disclosure** | [threat-model-credentials.md](threat-model-credentials.md), [threat-model-rest-api.md](threat-model-rest-api.md), [threat-model-sessions.md](threat-model-sessions.md), [threat-model-notifications.md](threat-model-notifications.md)         |
| **Denial of Service**      | [threat-model-rate-limiting.md](threat-model-rate-limiting.md), [threat-model-infrastructure.md](threat-model-infrastructure.md), [threat-model-notifications.md](threat-model-notifications.md)                                               |
| **Elevation of Privilege** | [threat-model-abac.md](threat-model-abac.md), [threat-model-governance.md](threat-model-governance.md), [threat-model-verification.md](threat-model-verification.md)                                                                           |

## Explicit Coverage Gaps

- **Client-side browser/SDK threat model**: No standalone `threat-model-frontend.md` exists yet; client storage and header protections are currently split across [secure-cookies.md](secure-cookies.md), [cors-policy.md](cors-policy.md), and [http-security-headers.md](http-security-headers.md).
- **Automated STRIDE completeness lint**: Coverage mapping in this index is maintained by review; there is no CI check asserting every new package adds a corresponding threat-model document.
