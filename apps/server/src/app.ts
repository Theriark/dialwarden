// The Dialwarden server (dev-work-plan P1-A): Fastify 5 with zod schemas,
// OpenAPI 3.1 at /api/v1/openapi.json, pino with redaction, SQLite through the
// store, authentication, the licence and entitlement gate, activity, the
// backup engine, connectors, servers, change sets and snapshots (P4), the
// Paid fleet layer (P9-A) with its notification channels (P9-B), and the
// built web app with its security headers (contract C8). buildApp() opens
// everything; app.close() closes it again.
import { hkdfSync, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import fastifyCookie from "@fastify/cookie";
import fastifySwagger from "@fastify/swagger";
import {
  EntitlementGate,
  loadKeyRing,
  REVOKED_LID_HASHES,
  ruleDates,
  type KeyRing,
} from "@dialwarden/entitlement";
import { loadPacks } from "@dialwarden/packs-schema/node";
import { eq } from "drizzle-orm";
import { fastify, type FastifyInstance } from "fastify";
import { ActivityService } from "./activity/service.js";
import { registerAuditRecording } from "./audit/record.js";
import { AuditService } from "./audit/service.js";
import { bootstrapOwner, openFirstRunSetup } from "./auth/bootstrap.js";
import { loadCommonPasswords } from "./auth/common-passwords.js";
import { SetupToken } from "./auth/first-run.js";
import { LoginLimiter } from "./auth/limiter.js";
import { AuthService } from "./auth/service.js";
import { SessionService } from "./auth/sessions.js";
import { backupsDir, SNAPSHOTS_DIR } from "./backup/engine.js";
import {
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  tightenPaths,
  tightenTree,
} from "./backup/private-modes.js";
import { BackupService } from "./backup/service.js";
import { loadBuildInfo } from "./build-info.js";
import { ChangeSetService } from "./changes/service.js";
import { loadConfig, type AppConfig } from "./config.js";
import { ConnectorService } from "./connectors/service.js";
import { createAead } from "./crypto/aead.js";
import { loadAppKey } from "./crypto/app-key.js";
import { HookService } from "./control/hooks.js";
import { users } from "./db/schema.js";
import { Settings } from "./db/settings.js";
import { DB_FILE, LOCK_FILE, Store } from "./db/store.js";
import { DriftService } from "./drift/service.js";
import { MatrixService } from "./fleet/matrix.js";
import type { AppContext } from "./http/context.js";
import { errorHandler } from "./http/errors.js";
import { registerGuard } from "./http/guard.js";
import { registerSecurityHeaders } from "./http/headers.js";
import { loadWebDist, webRoutes } from "./http/web.js";
import {
  openApiTransform,
  serializerCompiler,
  validatorCompiler,
} from "./http/zod.js";
import { LicenceService } from "./licence/service.js";
import { loggerOptions } from "./log.js";
import { ChannelService } from "./notifications/channels.js";
import { NotificationDispatcher } from "./notifications/dispatch.js";
import type { SmtpTlsOptions } from "./notifications/transports.js";
import { OidcAccounts } from "./oidc/accounts.js";
import type { OidcNetworkOptions } from "./oidc/network.js";
import { OidcService } from "./oidc/service.js";
import { EditableServers } from "./plan/editable.js";
import { PresetService } from "./presets/service.js";
import { RetentionService } from "./privacy/retention.js";
import { ReportService } from "./reports/service.js";
import { activityRoutes } from "./routes/activity.js";
import { apiAccessRoutes } from "./routes/api-access.js";
import { auditRoutes } from "./routes/audit.js";
import { authRoutes } from "./routes/auth.js";
import { changeRoutes } from "./routes/changes.js";
import { connectorRoutes } from "./routes/connectors.js";
import { demoRoutes } from "./routes/demo.js";
import { driftRoutes } from "./routes/drift.js";
import { fleetRoutes } from "./routes/fleet.js";
import { gameRoutes } from "./routes/games.js";
import { healthRoutes } from "./routes/health.js";
import { hookRoutes } from "./routes/hooks.js";
import { invitationRoutes } from "./routes/invitations.js";
import { licenceRoutes } from "./routes/licence.js";
import { notificationRoutes } from "./routes/notifications.js";
import { oidcRoutes } from "./routes/oidc.js";
import { presetRoutes } from "./routes/presets.js";
import { reportRoutes } from "./routes/reports.js";
import { retentionRoutes } from "./routes/retention.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { serverRoutes } from "./routes/servers.js";
import { systemRoutes } from "./routes/system.js";
import { userRoutes } from "./routes/users.js";
import { ScheduleService } from "./schedules/service.js";
import { seedDemoChannel, seedDemoServers } from "./servers/demo.js";
import { DemoDriftJob } from "./servers/demo-drift.js";
import { ServerService } from "./servers/service.js";
import { SnapshotStore } from "./snapshots/store.js";
import { TokenService } from "./team/api-access.js";
import { atLeast, serverLevel } from "./team/roles.js";
import { TeamService } from "./team/service.js";
import { VERSION } from "./version.js";

export { VERSION };

export interface BuildOptions {
  /** Environment to read (default process.env). */
  env?: NodeJS.ProcessEnv;
  /** Overrides on top of the environment (tests). */
  config?: Partial<AppConfig>;
  /** Public keys; tests inject throwaway keys here (default: the slots). */
  keys?: KeyRing;
  /** Revoked lid hashes (default: the compiled list). */
  revoked?: readonly string[];
  now?: () => Date;
  /** Where log lines go (tests read them); default standard output. */
  logStream?: NodeJS.WritableStream;
  /** Registers more routes before the app is ready (tests, later modules). */
  extend?: (app: FastifyInstance) => void;
  /** The build information file read in production (tests pass their own). */
  buildInfoFile?: string;
  /** Where the first-run setup line goes (default standard output). */
  out?: NodeJS.WritableStream;
  /**
   * Tests only, never read from the environment: requests that carry the
   * role-matrix header answer 299 once every access check passed.
   */
  authProbe?: boolean;
  /**
   * Tests only, never read from the environment: lets the OIDC client reach
   * an identity provider on 127.0.0.1 over http, or swaps its resolver.
   */
  oidcNetwork?: OidcNetworkOptions;
  /**
   * Tests only, never read from the environment: lets the notification
   * channels reach a test server on 127.0.0.1 (over http for the webhooks),
   * or swaps their resolver.
   */
  notificationNetwork?: OidcNetworkOptions;
  /** Tests only: extra CAs the SMTP channel trusts (a test certificate). */
  notificationTls?: SmtpTlsOptions;
  /**
   * Tests only, never read from the environment: the common-password list
   * the start checks instead of the shipped one (L18).
   */
  commonPasswordsPath?: string;
}

function cookieSecret(config: AppConfig, appKey: Buffer): string {
  if (config.sessionSecret !== null) {
    return config.sessionSecret;
  }
  const derived = hkdfSync(
    "sha256",
    appKey,
    Buffer.alloc(0),
    "dialwarden-session-cookie",
    32,
  );
  return Buffer.from(derived).toString("hex");
}

/**
 * The demo seed of DEMO_SEED (dev-work-plan P4-B step 5), before the server
 * listens. A failure is logged and never stops the server.
 */
async function seedDemo(app: FastifyInstance): Promise<void> {
  const { config, packs, servers, changes, connectors } = app.ctx;
  try {
    const created = await seedDemoServers({
      demoSeed: config.demoSeed,
      demoServersDir: config.demoServersDir,
      dataDir: config.dataDir,
      packsDir: config.packsDir,
      packs,
      servers,
      changes,
      connectors,
    });
    if (created.length > 0) {
      app.log.info({ servers: created }, "demo servers seeded");
    }
    const { channels, settings } = app.ctx;
    const demoSeed = config.demoSeed;
    if (seedDemoChannel({ demoSeed, channels, settings })) {
      app.log.info("demo in-app notification channel seeded");
    }
  } catch (error) {
    app.log.error({ err: error }, "demo seed failed");
  }
}

export async function buildApp(
  options: BuildOptions = {},
): Promise<FastifyInstance> {
  const env = options.env ?? process.env;
  const config: AppConfig = { ...loadConfig(env), ...options.config };
  const now = options.now ?? (() => new Date());
  const build = loadBuildInfo(env, options.buildInfoFile);
  const startedAt = now();

  const app = fastify({
    logger: loggerOptions(config.logLevel, options.logStream),
    trustProxy: config.trustProxy,
    genReqId: () => randomUUID(),
    requestIdHeader: false,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(errorHandler);

  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the configured data folder
  mkdirSync(config.dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
  // L18: a missing or changed common-password list stops the start.
  loadCommonPasswords(options.commonPasswordsPath);
  const appKey = loadAppKey(config.dataDir, config.appSecretKey);
  if (appKey.generated) {
    app.log.warn(
      "generated DATA_DIR/app-secret.key: back it up, a backup restores only with the same key",
    );
  }
  const aead = createAead(appKey.key);
  const store = new Store(config.dataDir, now);
  const migration = await store.open();
  // X5: the data folder and the live database are owner-only, also on a
  // volume an older image made 0750 with 0644 files. main.ts sets the umask
  // to 077 for every file made later; this fixes what exists. A path it
  // cannot change is logged, never fatal (as the L12 pass).
  const dataModes = await tightenPaths([
    { path: config.dataDir, mode: PRIVATE_DIR_MODE },
    ...[DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`, LOCK_FILE].map((name) => ({
      path: join(config.dataDir, name),
      mode: PRIVATE_FILE_MODE,
    })),
  ]);
  if (dataModes.failed.length > 0) {
    app.log.warn(
      { paths: dataModes.failed },
      "some data folder files could not be made owner-only",
    );
  }
  if (migration.applied.length > 0) {
    app.log.info(
      { applied: migration.applied, copy: migration.preMigrationCopy },
      "database migrated",
    );
  }

  const settings = new Settings(store);
  const activity = new ActivityService(store, now);
  const licences = new LicenceService({
    store,
    settings,
    aead,
    activity,
    rule: {
      keys: options.keys ?? loadKeyRing(),
      build: ruleDates(build, startedAt),
      revoked: options.revoked ?? REVOKED_LID_HASHES,
    },
    build,
    envLicence: config.envLicence,
    log: app.log,
    now,
  });
  // Game packs (contract C3): a broken pack is refused with a log line and
  // never stops the server.
  const packs = loadPacks(config.packsDir, app.log);
  const editable = new EditableServers(settings);
  const entitlement = new EntitlementGate(
    () => licences.current(),
    () => editable.effective(),
  );
  const connectors = new ConnectorService({
    store,
    aead,
    dataDir: config.dataDir,
    now,
  });
  const servers = new ServerService({
    store,
    aead,
    connectors,
    packs: packs.packs,
    entitlement,
    now,
  });
  // The Free fallback of P1 learns which servers exist and which were
  // edited last (rnd-report-1 3.4).
  editable.setProviders({
    recentlyEdited: () => servers.recentlyEdited(),
    exists: (id) => servers.exists(id),
  });
  // L12 step 1: snapshots and backups written 0750/0640 by older versions
  // become owner-only before anything reads or adds to them.
  // A path it cannot change is logged, never fatal (Delivery, 7 Dec).
  let tightened = 0;
  const untightened: { path: string; reason: string }[] = [];
  for (const folder of [
    join(config.dataDir, SNAPSHOTS_DIR),
    backupsDir(config.dataDir),
  ]) {
    const result = await tightenTree(folder);
    tightened += result.changed;
    untightened.push(...result.failed);
    if (result.skippedLink) {
      app.log.warn(
        { folder },
        "snapshot or backup folder is a symbolic link: its modes were not tightened",
      );
    }
  }
  if (tightened > 0) {
    app.log.info({ changed: tightened }, "snapshot and backup modes tightened");
  }
  if (untightened.length > 0) {
    app.log.warn(
      { paths: untightened },
      "some snapshot or backup files could not be made owner-only",
    );
  }
  const snapshots = new SnapshotStore(store, config.dataDir, now);
  // The hooks of P6-B (contract C7): the per-server hook configuration, the
  // status probes and the hook runs. The change set service holds a server's
  // lock while it applies, so the hook service never reads a server's files
  // from inside an apply.
  const hooks = new HookService({
    store,
    aead,
    activity,
    servers,
    connectors,
    waitMs: config.hookWaitMs,
    now,
  });
  const changes = new ChangeSetService({
    store,
    aead,
    servers,
    snapshots,
    activity,
    entitlement,
    hooks,
    now,
  });
  hooks.setChanges(changes);
  const presets = new PresetService({
    store,
    packs: packs.packs,
    servers,
    changes,
    entitlement,
    log: app.log,
    now,
  });
  // One login limiter for sign-in, invitation accepts and reset links, so
  // failed attempts of every kind count against the same client address.
  const limiter = new LoginLimiter(() => now().getTime());
  const sessions = new SessionService(store, now);
  const team = new TeamService({
    store,
    activity,
    entitlement,
    sessions,
    limiter,
    baseUrl: config.baseUrl,
    now,
  });
  // A pending change is written only while the user who applied it may
  // still write on the server (P10-A L21), the rule schedules follow too;
  // a raw patch or a shell-file restore also still needs an admin (P10-B N2).
  changes.setWriterCheck((userId, serverId, needsAdmin) => {
    const user = store.db
      .select({ id: users.id, email: users.email, role: users.role })
      .from(users)
      .where(eq(users.id, userId))
      .get();
    if (user === undefined) return false;
    const principal = team.principalOf(user);
    if (needsAdmin && !atLeast(principal.role, "admin")) return false;
    const grant = team.grantLevel(user.id, serverId);
    return serverLevel(principal, grant) === "write";
  });
  const audit = new AuditService({ store, settings, appKey: appKey.key, now });
  const retention = new RetentionService({
    store,
    settings,
    snapshots,
    audit,
    log: app.log,
    now,
  });
  // The Paid fleet layer of P9-A. The scheduler and the drift checks run as
  // croner jobs started by main.ts (tests call their tick() with a fake
  // clock); both do nothing on Free.
  const schedules = new ScheduleService({
    store,
    aead,
    servers,
    changes,
    team,
    activity,
    entitlement,
    log: app.log,
    now,
  });
  const drift = new DriftService({
    store,
    servers,
    changes,
    entitlement,
    log: app.log,
    now,
  });
  const notifications = new NotificationDispatcher({
    activity,
    entitlement,
    log: app.log,
  });
  const reports = new ReportService({
    store,
    servers,
    packs: packs.packs,
    now,
  });
  // The P9-B channels on the dispatch seam: none exists by default, so the
  // image makes no outbound call with its default settings.
  const channels = new ChannelService({
    store,
    aead,
    entitlement,
    dispatcher: notifications,
    servers,
    packs: packs.packs,
    reports,
    log: app.log,
    network: options.notificationNetwork,
    tls: options.notificationTls,
    now,
  });
  channels.start();
  const ctx: AppContext = {
    config,
    version: VERSION,
    build,
    store,
    settings,
    appKey,
    aead,
    activity,
    licences,
    entitlement,
    editable,
    sessions,
    auth: new AuthService({ store, aead, activity, now, limiter }),
    setupToken: new SetupToken(config.dataDir),
    backups: new BackupService({
      store,
      activity,
      aead,
      appKey: appKey.key,
      log: app.log,
      appVersion: VERSION,
      revision: build.revision,
      now,
    }),
    connectors,
    packs: packs.packs,
    servers,
    hooks,
    changes,
    presets,
    snapshots,
    team,
    tokens: new TokenService({ store, entitlement, now }),
    audit,
    retention,
    oidc: new OidcService({
      settings,
      aead,
      entitlement,
      accounts: new OidcAccounts({
        store,
        sessions,
        activity,
        entitlement,
        now,
      }),
      baseUrl: config.baseUrl,
      network: options.oidcNetwork,
      now,
    }),
    schedules,
    drift,
    matrix: new MatrixService({ packs: packs.packs, servers, changes }),
    reports,
    notifications,
    channels,
    demoDrift: new DemoDriftJob({
      demoSeed: config.demoSeed,
      servers,
      changes,
      log: app.log,
      now,
    }),
    maintenance: false,
    importing: false,
    routes: [],
  };
  app.decorate("ctx", ctx);
  // Before the server listens: the owner from DEV_SEED_OWNER_*, then the
  // setup token while no owner exists (R&D decision THE-2141).
  await bootstrapOwner(ctx, env, app.log, now);
  openFirstRunSetup(ctx, options.out ?? process.stdout);
  await seedDemo(app);
  app.addHook("onRoute", (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      ctx.routes.push({
        method: String(method),
        url: route.url,
        auth: route.config?.auth ?? null,
        entitlement: route.config?.entitlement ?? null,
        server: route.config?.server ?? null,
        tokens: route.config?.tokens ?? true,
        params: route.schema?.params ?? null,
        body: route.schema?.body ?? null,
      });
    }
  });
  app.addHook("onClose", async () => {
    await ctx.backups.stop();
    ctx.retention.stop();
    await ctx.schedules.stop();
    await ctx.drift.stop();
    ctx.demoDrift.stop();
    ctx.channels.stop();
    ctx.notifications.stop();
    await ctx.notifications.idle();
    ctx.store.close();
  });

  await app.register(fastifyCookie, {
    secret: cookieSecret(config, appKey.key),
  });
  // The first-run import streams its body (see routes/auth.ts).
  app.addContentTypeParser(
    "application/octet-stream",
    (_request, payload, done) => {
      done(null, payload);
    },
  );
  await app.register(fastifySwagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Dialwarden API",
        version: VERSION,
        description:
          "Session cookie dw_session plus the X-CSRF-Token header on every state-changing request.",
      },
    },
    transform: openApiTransform,
  });
  registerGuard(app, { authProbe: options.authProbe === true });
  registerAuditRecording(app);
  // Contract C8: the built web app (none in tests and API-only runs) and the
  // security headers of every response.
  const web = loadWebDist(config.webDist, app.log);
  registerSecurityHeaders(app, web?.scriptHashes ?? [], config.baseUrl);

  healthRoutes(app);
  authRoutes(app);
  licenceRoutes(app);
  activityRoutes(app);
  systemRoutes(app);
  gameRoutes(app);
  connectorRoutes(app);
  serverRoutes(app);
  changeRoutes(app);
  presetRoutes(app);
  hookRoutes(app);
  userRoutes(app);
  oidcRoutes(app);
  apiAccessRoutes(app);
  invitationRoutes(app);
  auditRoutes(app);
  retentionRoutes(app);
  scheduleRoutes(app);
  driftRoutes(app);
  fleetRoutes(app);
  reportRoutes(app);
  notificationRoutes(app);
  demoRoutes(app);
  app.get(
    "/api/v1/openapi.json",
    { config: { auth: "public" }, schema: { hide: true } },
    async () => app.swagger(),
  );
  if (web !== null) {
    webRoutes(app, web);
  }
  options.extend?.(app);

  await app.ready();
  return app;
}
