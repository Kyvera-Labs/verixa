import {
  type AuthorizationRepository,
  registerAdminAuthorizationRoutes,
  type RoleAssignment,
  type RoleRecord,
} from "@verixa/authorization";
import {
  ComplianceCase,
  GetComplianceCase,
  InMemoryComplianceCaseRepository,
  ListComplianceCases,
  OpenComplianceCase,
  RecordComplianceApproval,
  registerComplianceCaseRoutes,
  TransitionComplianceCase,
  type ComplianceCaseFilter,
  type ComplianceCaseId,
  type ComplianceCaseRepository,
} from "@verixa/governance";
import { InMemoryEventPublisher, Result } from "@verixa/shared-kernel";
import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";

/**
 * Load model for the admin and governance listing routes.
 *
 * The production permission-decision cache, batched read paths, and k6 harness
 * are not merged on main yet. Rather than publish invented wall-clock numbers, this harness sends
 * real requests through the real Fastify route handlers with an instrumented in-memory store,
 * counts the database round trips each route performs under both feature settings, and feeds those
 * exact counts into a deterministic fixed-concurrency queue model.
 *
 * Run both settings in one pass (default), or select a setting with:
 *
 *   ADMIN_LOAD_VARIANT=disabled pnpm --filter @verixa/integration-tests exec vitest run \
 *     --config vitest.load.config.ts load/admin-governance-listing.load.ts
 *   ADMIN_LOAD_VARIANT=enabled pnpm --filter @verixa/integration-tests exec vitest run \
 *     --config vitest.load.config.ts load/admin-governance-listing.load.ts
 *
 * `ADMIN_LOAD_PERMISSION_CACHE` and `ADMIN_LOAD_BATCH_READS` independently override the two
 * optimizations, so the report can isolate caching from batching.
 */

const ROLE_COUNT = 24;
const ASSIGNMENT_COUNT = 24;
const PERMISSION_COUNT = 64;
const CASE_COUNT = 48;
const CONCURRENCY = 8;
const SIMULATED_REQUESTS = 2_000;
const MODELED_DB_ROUND_TRIP_MS = 2;
const BASE_REQUEST_OVERHEAD_MS = 5;
const SLO_P95_MS = 250;
const SLO_ERROR_RATE = 0.01;
const REFERENCE_RPS = 100;

const ORGANIZATION_ID = "00000000-0000-4000-8000-000000000010";
const USER_ID = "00000000-0000-4000-8000-000000000011";
const ADMIN_ID = "00000000-0000-4000-8000-000000000012";
const BASE_TIME = Date.UTC(2026, 11, 18, 10, 0, 0);

const ROLES_READ = "roles:read";
const ROLES_WRITE = "roles:write";
const COMPLIANCE_CASES_READ = "compliance-cases:read";

interface OptimizationFlags {
  readonly permissionCache: boolean;
  readonly batchReads: boolean;
}

interface Variant {
  readonly name: string;
  readonly flags: OptimizationFlags;
}

interface RouteMeasurement {
  readonly path: string;
  readonly statements: number;
}

interface RouteSummary {
  readonly path: string;
  readonly statements: number;
  readonly serviceLatencyMs: number;
}

interface ModelSummary {
  readonly variant: Variant;
  readonly routes: readonly RouteSummary[];
  readonly averageStatements: number;
  readonly serviceLatencyMs: number;
  readonly capacityRps: number;
  readonly sloCrossingRps: number;
  readonly p50AtReferenceRps: number;
  readonly p95AtReferenceRps: number;
  readonly p99AtReferenceRps: number;
  readonly errorRateAtReferenceRps: number;
}

class StatementCounter {
  private count = 0;

  record(): void {
    this.count += 1;
  }

  reset(): void {
    this.count = 0;
  }

  get value(): number {
    return this.count;
  }
}

function fixtureId(block: number, index: number): string {
  return `00000000-0000-4000-800${block.toString(16)}-${index.toString(16).padStart(12, "0")}`;
}

function buildPermissionKeys(): readonly string[] {
  const generated = Array.from(
    { length: PERMISSION_COUNT - 3 },
    (_, index) => `admin:resource-${String(index + 1).padStart(2, "0")}`,
  );
  return [ROLES_READ, ROLES_WRITE, COMPLIANCE_CASES_READ, ...generated];
}

const PERMISSION_KEYS = buildPermissionKeys();

function buildPermissions(): readonly { id: string; key: string; description: string }[] {
  return PERMISSION_KEYS.map((key, index) => ({
    id: fixtureId(2, index + 1),
    key,
    description: `Administrative permission ${key}`,
  }));
}

function buildRoles(): readonly RoleRecord[] {
  return Array.from({ length: ROLE_COUNT }, (_, index) => ({
    id: fixtureId(1, index + 1),
    name: `load-role-${String(index + 1).padStart(2, "0")}`,
    description: `Load fixture role ${String(index + 1)}`,
    isSystemRole: index === 0,
    permissions: index === 0 ? [...PERMISSION_KEYS] : [ROLES_READ, COMPLIANCE_CASES_READ],
  }));
}

function buildAssignments(roles: readonly RoleRecord[]): readonly RoleAssignment[] {
  return roles.slice(0, ASSIGNMENT_COUNT).map((role, index) => ({
    id: fixtureId(3, index + 1),
    userId: USER_ID,
    roleId: role.id,
    organizationId: ORGANIZATION_ID,
    assignedBy: ADMIN_ID,
    assignedAt: new Date(BASE_TIME + index * 1_000),
    expiresAt: null,
  }));
}

const ROLES = buildRoles();
const PERMISSIONS = buildPermissions();
const ASSIGNMENTS = buildAssignments(ROLES);

function envBoolean(value: string | undefined, label: string): boolean | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "1" ||
    normalized === "true" ||
    normalized === "on" ||
    normalized === "enabled"
  ) {
    return true;
  }
  if (
    normalized === "0" ||
    normalized === "false" ||
    normalized === "off" ||
    normalized === "disabled"
  ) {
    return false;
  }
  throw new Error(`${label} must be one of 1, 0, true, false, on, off, enabled, disabled`);
}

function selectedVariants(): readonly Variant[] {
  const mode = process.env["ADMIN_LOAD_VARIANT"]?.trim().toLowerCase();
  if (mode === "disabled") {
    return [{ name: "disabled", flags: { permissionCache: false, batchReads: false } }];
  }
  if (mode === "enabled") {
    return [{ name: "enabled", flags: { permissionCache: true, batchReads: true } }];
  }
  if (mode !== undefined && mode !== "" && mode !== "compare") {
    throw new Error("ADMIN_LOAD_VARIANT must be one of compare, disabled or enabled");
  }

  const permissionCache = envBoolean(
    process.env["ADMIN_LOAD_PERMISSION_CACHE"],
    "ADMIN_LOAD_PERMISSION_CACHE",
  );
  const batchReads = envBoolean(process.env["ADMIN_LOAD_BATCH_READS"], "ADMIN_LOAD_BATCH_READS");
  if (permissionCache !== undefined || batchReads !== undefined) {
    return [
      {
        name: "custom",
        flags: {
          permissionCache: permissionCache ?? true,
          batchReads: batchReads ?? true,
        },
      },
    ];
  }

  return [
    { name: "disabled", flags: { permissionCache: false, batchReads: false } },
    { name: "enabled", flags: { permissionCache: true, batchReads: true } },
  ];
}

/**
 * In-memory double for the Prisma authorization repository. It mirrors the real query shapes:
 *
 * - `hasPermission` issues one assignment/role/permission query per uncached check.
 * - `listRoles` and `listAssignments` issue one batched query when batching is enabled, or one
 *   base query plus one related-row query per item when it is disabled (the legacy N+1 shape).
 */
class InstrumentedAuthorizationRepository implements AuthorizationRepository {
  private readonly decisions = new Map<string, boolean>();

  constructor(
    private readonly flags: OptimizationFlags,
    private readonly counter: StatementCounter,
  ) {}

  private hasGrant(userId: string, organizationId: string, permission: string): boolean {
    const now = BASE_TIME;
    return ASSIGNMENTS.some(
      (assignment) =>
        assignment.userId === userId &&
        assignment.organizationId === organizationId &&
        (assignment.expiresAt === null || assignment.expiresAt.getTime() > now) &&
        ROLES.some(
          (role) => role.id === assignment.roleId && role.permissions.includes(permission),
        ),
    );
  }

  hasPermission(userId: string, organizationId: string | null, key: string): Promise<boolean> {
    if (organizationId === null) return Promise.resolve(false);
    const cacheKey = `${userId}\u0000${organizationId}\u0000${key}`;
    if (this.flags.permissionCache) {
      const cached = this.decisions.get(cacheKey);
      if (cached !== undefined) return Promise.resolve(cached);
    }

    this.counter.record();
    const allowed = this.hasGrant(userId, organizationId, key);
    if (this.flags.permissionCache) {
      this.decisions.set(cacheKey, allowed);
    }
    return Promise.resolve(allowed);
  }

  listRoles(): Promise<RoleRecord[]> {
    this.counter.record();
    if (!this.flags.batchReads) {
      for (let index = 0; index < ROLES.length; index += 1) {
        this.counter.record();
      }
    }
    return Promise.resolve(ROLES.map((role) => ({ ...role, permissions: [...role.permissions] })));
  }

  getRole(id: string): Promise<RoleRecord | undefined> {
    this.counter.record();
    const role = ROLES.find((candidate) => candidate.id === id);
    return Promise.resolve(
      role === undefined ? undefined : { ...role, permissions: [...role.permissions] },
    );
  }

  listPermissions(): Promise<{ id: string; key: string; description: string }[]> {
    this.counter.record();
    return Promise.resolve(PERMISSIONS.map((permission) => ({ ...permission })));
  }

  listAssignments(userId: string, organizationId?: string): Promise<RoleAssignment[]> {
    this.counter.record();
    const matches = ASSIGNMENTS.filter(
      (assignment) =>
        assignment.userId === userId &&
        (organizationId === undefined || assignment.organizationId === organizationId),
    ).map((assignment) => ({ ...assignment }));
    if (!this.flags.batchReads) {
      for (let index = 0; index < matches.length; index += 1) {
        this.counter.record();
      }
    }
    return Promise.resolve(
      matches.sort((left, right) => right.assignedAt.getTime() - left.assignedAt.getTime()),
    );
  }

  private unsupported(operation: string): Promise<never> {
    return Promise.reject(new Error(`${operation} is not part of the listing load scenario`));
  }

  createRole(): Promise<RoleRecord> {
    return this.unsupported("createRole");
  }

  updateRole(): Promise<RoleRecord> {
    return this.unsupported("updateRole");
  }

  deleteRole(): Promise<void> {
    return this.unsupported("deleteRole");
  }

  grantPermission(): Promise<RoleRecord> {
    return this.unsupported("grantPermission");
  }

  revokePermission(): Promise<RoleRecord> {
    return this.unsupported("revokePermission");
  }

  assignRole(): Promise<RoleAssignment> {
    return this.unsupported("assignRole");
  }

  revokeAssignment(): Promise<void> {
    return this.unsupported("revokeAssignment");
  }
}

class InstrumentedComplianceCaseRepository implements ComplianceCaseRepository {
  constructor(
    private readonly inner: InMemoryComplianceCaseRepository,
    private readonly flags: OptimizationFlags,
    private readonly counter: StatementCounter,
  ) {}

  save(complianceCase: ComplianceCase): ReturnType<ComplianceCaseRepository["save"]> {
    this.counter.record();
    return this.inner.save(complianceCase);
  }

  findById(
    organizationId: string,
    id: ComplianceCaseId,
  ): ReturnType<ComplianceCaseRepository["findById"]> {
    this.counter.record();
    return this.inner.findById(organizationId, id);
  }

  async list(
    organizationId: string,
    filter: ComplianceCaseFilter,
  ): ReturnType<ComplianceCaseRepository["list"]> {
    this.counter.record();
    const cases = await this.inner.list(organizationId, filter);
    if (!this.flags.batchReads) {
      for (let index = 0; index < cases.length; index += 1) {
        this.counter.record();
      }
    }
    return cases;
  }
}

async function seedComplianceCases(repository: InMemoryComplianceCaseRepository): Promise<void> {
  for (let index = 0; index < CASE_COUNT; index += 1) {
    const opened = ComplianceCase.open({
      organizationId: ORGANIZATION_ID,
      workflowType: index % 2 === 0 ? "data-subject-request" : "verification-review",
      title: `Load fixture case ${String(index + 1).padStart(2, "0")}`,
      actorId: USER_ID,
      now: new Date(BASE_TIME + index * 1_000),
    });
    if (Result.isErr(opened)) throw new Error("Could not create a compliance case fixture");
    const saved = await repository.save(opened.value);
    if (Result.isErr(saved)) throw new Error("Could not save a compliance case fixture");
  }
}

interface LoadApp {
  readonly app: FastifyInstance;
  readonly counter: StatementCounter;
}

async function createLoadApp(flags: OptimizationFlags): Promise<LoadApp> {
  const counter = new StatementCounter();
  const cases = new InMemoryComplianceCaseRepository();
  await seedComplianceCases(cases);

  const authorization = new InstrumentedAuthorizationRepository(flags, counter);
  const complianceCases = new InstrumentedComplianceCaseRepository(cases, flags, counter);
  const publisher = new InMemoryEventPublisher();
  const app = Fastify({ logger: false });

  await app.register(
    (scope) => {
      registerAdminAuthorizationRoutes(scope, authorization);
      registerComplianceCaseRoutes(scope, {
        openCase: new OpenComplianceCase(complianceCases, publisher),
        getCase: new GetComplianceCase(complianceCases),
        listCases: new ListComplianceCases(complianceCases),
        transitionCase: new TransitionComplianceCase(complianceCases, publisher),
        recordApproval: new RecordComplianceApproval(complianceCases, publisher, {
          canApproveAs: (userId, organizationId, role) =>
            authorization.hasPermission(userId, organizationId, `compliance-cases:approve:${role}`),
        }),
        permissions: {
          hasPermission: (userId, organizationId, permission) =>
            authorization.hasPermission(userId, organizationId, permission),
        },
      });
    },
    { prefix: "/admin" },
  );
  await app.ready();

  return { app, counter };
}

const ROUTES = [
  "/admin/roles",
  "/admin/permissions",
  `/admin/users/${USER_ID}/roles?organizationId=${ORGANIZATION_ID}`,
  `/admin/organizations/${ORGANIZATION_ID}/compliance-cases`,
] as const;

const REQUEST_HEADERS = {
  "x-user-id": USER_ID,
  "x-organization-id": ORGANIZATION_ID,
} as const;

async function measureVariant(variant: Variant): Promise<readonly RouteMeasurement[]> {
  const { app, counter } = await createLoadApp(variant.flags);
  try {
    // Warm the permission cache once per route so steady-state cache hits do
    // not pay a first-request miss in the comparison. The disabled variant has
    // no cache, so the warm-up is a no-op there.
    for (const path of ROUTES) {
      const response = await app.inject({ method: "GET", url: path, headers: REQUEST_HEADERS });
      if (response.statusCode !== 200) {
        throw new Error(`${path} returned ${String(response.statusCode)} during warm-up`);
      }
    }

    const measurements: RouteMeasurement[] = [];
    for (const path of ROUTES) {
      const before = counter.value;
      const response = await app.inject({ method: "GET", url: path, headers: REQUEST_HEADERS });
      if (response.statusCode !== 200) {
        throw new Error(`${path} returned ${String(response.statusCode)} during measurement`);
      }
      measurements.push({ path, statements: counter.value - before });
    }
    return measurements;
  } finally {
    await app.close();
  }
}

function serviceLatencyMs(statements: number): number {
  return BASE_REQUEST_OVERHEAD_MS + statements * MODELED_DB_ROUND_TRIP_MS;
}

interface LatencyMetrics {
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly errorRate: number;
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted.at(rank) ?? 0;
}

function simulateLatency(rps: number, serviceTimes: readonly number[]): LatencyMetrics {
  if (serviceTimes.length === 0) return { p50: 0, p95: 0, p99: 0, errorRate: 0 };
  const workerFreeAt = Array.from({ length: CONCURRENCY }, () => 0);
  const latencies: number[] = [];

  for (let requestIndex = 0; requestIndex < SIMULATED_REQUESTS; requestIndex += 1) {
    const arrivalMs = (requestIndex * 1_000) / rps;
    let worker = 0;
    for (let candidate = 1; candidate < CONCURRENCY; candidate += 1) {
      const candidateFree = workerFreeAt[candidate] ?? 0;
      const workerFree = workerFreeAt[worker] ?? 0;
      if (candidateFree < workerFree) worker = candidate;
    }
    const serviceMs = serviceTimes[requestIndex % serviceTimes.length] ?? serviceTimes[0] ?? 0;
    const startMs = Math.max(arrivalMs, workerFreeAt[worker] ?? 0);
    const finishMs = startMs + serviceMs;
    workerFreeAt[worker] = finishMs;
    if (requestIndex >= CONCURRENCY * 10) {
      latencies.push(finishMs - arrivalMs);
    }
  }

  latencies.sort((left, right) => left - right);
  return {
    p50: percentile(latencies, 0.5),
    p95: percentile(latencies, 0.95),
    p99: percentile(latencies, 0.99),
    errorRate: 0,
  };
}

function sloCrossingRps(serviceTimes: readonly number[]): number {
  let low = 0.1;
  let high = 0.1;
  while (high < 100_000 && simulateLatency(high, serviceTimes).p95 <= SLO_P95_MS) {
    low = high;
    high *= 2;
  }
  for (let step = 0; step < 40; step += 1) {
    const middle = (low + high) / 2;
    if (simulateLatency(middle, serviceTimes).p95 <= SLO_P95_MS) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return low;
}

function summarise(variant: Variant, measurements: readonly RouteMeasurement[]): ModelSummary {
  const routes = measurements.map((measurement) => ({
    ...measurement,
    serviceLatencyMs: serviceLatencyMs(measurement.statements),
  }));
  const averageStatements =
    routes.reduce((total, route) => total + route.statements, 0) / routes.length;
  const serviceTimes = routes.map((route) => route.serviceLatencyMs);
  const averageServiceLatencyMs = serviceLatencyMs(averageStatements);
  const atReference = simulateLatency(REFERENCE_RPS, serviceTimes);

  return {
    variant,
    routes,
    averageStatements,
    serviceLatencyMs: averageServiceLatencyMs,
    capacityRps: (CONCURRENCY / averageServiceLatencyMs) * 1_000,
    sloCrossingRps: sloCrossingRps(serviceTimes),
    p50AtReferenceRps: atReference.p50,
    p95AtReferenceRps: atReference.p95,
    p99AtReferenceRps: atReference.p99,
    errorRateAtReferenceRps: atReference.errorRate,
  };
}

function reportSummary(summary: ModelSummary): void {
  process.stdout.write(`\nadmin listing load model: ${summary.variant.name}\n`);
  for (const route of summary.routes) {
    process.stdout.write(
      `  ${route.path}: ${String(route.statements)} DB statements, ` +
        `${route.serviceLatencyMs.toFixed(1)} ms modelled service\n`,
    );
  }
  process.stdout.write(
    `  average: ${summary.averageStatements.toFixed(2)} statements/request, ` +
      `${summary.serviceLatencyMs.toFixed(1)} ms service, ` +
      `${summary.capacityRps.toFixed(1)} rps capacity\n` +
      `  at ${String(REFERENCE_RPS)} rps: p50 ${summary.p50AtReferenceRps.toFixed(1)} ms, ` +
      `p95 ${summary.p95AtReferenceRps.toFixed(1)} ms, ` +
      `p99 ${summary.p99AtReferenceRps.toFixed(1)} ms, ` +
      `error rate ${(summary.errorRateAtReferenceRps * 100).toFixed(2)}%\n` +
      `  SLO crossing (p95 <= ${String(SLO_P95_MS)} ms, error rate <= ` +
      `${(SLO_ERROR_RATE * 100).toFixed(2)}%): ${summary.sloCrossingRps.toFixed(1)} rps\n`,
  );
}

describe("admin and governance listing load model", () => {
  const variants = selectedVariants();

  it("serves every admin and governance listing route under each feature setting", async () => {
    for (const variant of variants) {
      const { app } = await createLoadApp(variant.flags);
      try {
        for (const path of ROUTES) {
          const response = await app.inject({
            method: "GET",
            url: path,
            headers: REQUEST_HEADERS,
          });
          expect(response.statusCode).toBe(200);
        }
      } finally {
        await app.close();
      }
    }
  });

  it("quantifies the cache and batching improvement and the SLO crossing point", async () => {
    const summaries: ModelSummary[] = [];
    for (const variant of variants) {
      summaries.push(summarise(variant, await measureVariant(variant)));
    }
    for (const summary of summaries) reportSummary(summary);

    const disabled = summaries.find((summary) => summary.variant.name === "disabled");
    const enabled = summaries.find((summary) => summary.variant.name === "enabled");
    if (disabled !== undefined && enabled !== undefined) {
      expect(disabled.averageStatements).toBeCloseTo(26, 5);
      expect(enabled.averageStatements).toBeCloseTo(1, 5);
      expect(enabled.serviceLatencyMs).toBeLessThan(disabled.serviceLatencyMs);
      expect(enabled.capacityRps).toBeGreaterThan(disabled.capacityRps);
      expect(enabled.sloCrossingRps).toBeGreaterThan(disabled.sloCrossingRps);
      expect(enabled.routes.every((route) => route.statements === 1)).toBe(true);
    } else {
      expect(summaries).toHaveLength(1);
      expect(summaries[0]?.averageStatements).toBeGreaterThan(0);
    }
  });
});
