// Scheduled changes (dev-work-plan P9-A step 3, Paid feature schedules), on
// a fake clock: the app's now() is a variable the tests move, and the tests
// call tick() where the croner job would. A run-at schedule runs once and
// reverts at its revert time; a cron schedule runs on its pattern and
// reverts some minutes after each run; a run missed while the app was down
// runs once inside the one-hour grace window and is marked missed outside
// it; on Free every schedule is paused (nothing runs or reverts) and Paid
// resumes them. Each run is a change set of cause schedule and writes
// schedule.run, each revert schedule.reverted (contract C6).
import { SECRET_MASK } from "@dialwarden/packs-schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activityOf,
  addServer,
  apiOf,
  editOutside,
  ENSHROUDED_SECRET,
  enshroudedFolder,
  fileText,
  PALWORLD_SETTINGS,
} from "../../test/servers.js";
import {
  call,
  INT_SETTING,
  inviteAndAccept,
  keepSignedIn,
  teamFixture,
  toFree,
  toPaid,
  type TeamFixture,
} from "../../test/team.js";
import { GRACE_MS } from "./service.js";

const START = Date.parse("2026-12-01T10:00:00.000Z");
const MINUTE = 60_000;

let clock = START;
let t: TeamFixture;

const at = (minutes: number) => new Date(START + minutes * MINUTE);
const iso = (minutes: number) => at(minutes).toISOString();

/** Moves the clock to START plus minutes and runs one scheduler tick. */
async function tickAt(minutes: number): Promise<void> {
  clock = START + minutes * MINUTE;
  keepSignedIn(t.app, new Date(clock));
  await t.app.ctx.schedules.tick();
}

interface ScheduleBody {
  id: string;
  kind: string;
  state: string;
  pausedReason: string | null;
  nextRunAt: string | null;
  revertDueAt: string | null;
  lastRunAt: string | null;
  lastResult: string | null;
  lastChangeSetId: string | null;
  lastRevertResult: string | null;
  edits: { settingKey: string; value: unknown }[];
}

/** POST /api/v1/schedules as the owner; fails the test unless 201. */
async function schedule(body: Record<string, unknown>): Promise<ScheduleBody> {
  const response = await apiOf(t.app, t.owner).post("/api/v1/schedules", {
    server: t.servers.a,
    name: "evening",
    edits: [{ settingKey: INT_SETTING, value: 7 }],
    ...body,
  });
  if (response.statusCode !== 201) {
    throw new Error(`schedule: ${response.statusCode} ${response.body}`);
  }
  return response.json<ScheduleBody>();
}

/** The schedule as the service holds it (works on Free too). */
const stateOf = (id: string) =>
  t.app.ctx.schedules.get(id) as unknown as ScheduleBody;

const maxPlayers = async () => {
  const text = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
  // eslint-disable-next-line security/detect-non-literal-regexp -- a pack setting key
  return new RegExp(`${INT_SETTING}=(\\d+)`).exec(text)?.[1];
};

/** The change sets of cause schedule on demo-a. */
function scheduleChangeSets(): number {
  const row = t.app.ctx.store.sqlite
    .prepare(
      // A run (schedule) and a revert (schedule_revert, Gate 2 N23).
      "SELECT count(*) AS n FROM change_sets WHERE cause IN ('schedule', 'schedule_revert') AND server_id = ?",
    )
    .get(t.servers.a) as { n: number };
  return row.n;
}

async function scheduleEvents() {
  const rows = await activityOf(apiOf(t.app, t.owner), t.servers.a);
  return rows.filter((row) => row.type.startsWith("schedule."));
}

beforeEach(async () => {
  clock = START;
  t = await teamFixture({ now: () => new Date(clock) });
});

afterEach(async () => {
  await t.current.close();
});

describe("run-at schedules", () => {
  it("runs at its time as a change set of cause schedule and reverts", async () => {
    const made = await schedule({ runAt: iso(10), revertAt: iso(70) });
    expect(made).toMatchObject({
      kind: "once",
      state: "active",
      pausedReason: null,
      nextRunAt: iso(10),
    });
    await tickAt(5);
    expect(await maxPlayers()).toBe("30");
    expect(scheduleChangeSets()).toBe(0);

    await tickAt(10.5);
    expect(await maxPlayers()).toBe("7");
    const ran = stateOf(made.id);
    expect(ran).toMatchObject({
      state: "active",
      nextRunAt: null,
      lastRunAt: iso(10),
      lastResult: "applied",
      revertDueAt: iso(70),
    });
    const changeSet = await apiOf(t.app, t.owner).get(
      `/api/v1/change-sets/${ran.lastChangeSetId ?? ""}`,
    );
    expect(changeSet.json<{ cause: string }>().cause).toBe("schedule");

    await tickAt(71);
    expect(await maxPlayers()).toBe("30");
    expect(stateOf(made.id)).toMatchObject({
      state: "done",
      revertDueAt: null,
      lastRevertResult: "applied",
    });
    const events = await scheduleEvents();
    expect(events.map((row) => row.type)).toEqual([
      "schedule.run",
      "schedule.reverted",
    ]);
    // Gate 2 N23: the revert's change set has its own cause.
    const causes = t.app.ctx.store.sqlite
      .prepare(
        "SELECT cause FROM change_sets WHERE server_id = ? AND cause LIKE 'schedule%' ORDER BY created_at",
      )
      .all(t.servers.a) as { cause: string }[];
    expect(causes.map((row) => row.cause)).toEqual([
      "schedule",
      "schedule_revert",
    ]);
    const revertSet = (events[1]?.data as { changeSetId?: string }).changeSetId;
    const shown = await apiOf(t.app, t.owner).get(
      `/api/v1/change-sets/${revertSet ?? ""}`,
    );
    expect(shown.json<{ cause: string }>().cause).toBe("schedule_revert");
    // The run acts as its author; the activity API shows the author's label.
    // The display name, never the e-mail (Gate 2 N19).
    expect(events[0]?.actor).toBe("Owner");
    expect(events[0]?.data).toMatchObject({
      scheduleId: made.id,
      result: "applied",
      due: iso(10),
    });
    expect(events[1]?.data).toMatchObject({
      scheduleId: made.id,
      result: "applied",
    });
    expect(scheduleChangeSets()).toBe(2);
  });

  it("runs once without a revert and is done", async () => {
    const made = await schedule({ runAt: iso(10) });
    await tickAt(11);
    await tickAt(12);
    expect(stateOf(made.id)).toMatchObject({
      state: "done",
      lastResult: "applied",
      revertDueAt: null,
    });
    expect(scheduleChangeSets()).toBe(1);
    expect(await maxPlayers()).toBe("7");
  });

  it("records no_change when the files already hold the values", async () => {
    const made = await schedule({
      runAt: iso(10),
      revertAt: iso(20),
      edits: [{ settingKey: INT_SETTING, value: 30 }],
    });
    await tickAt(11);
    expect(stateOf(made.id)).toMatchObject({
      state: "done",
      lastResult: "no_change",
      revertDueAt: null,
    });
  });
});

describe("missed runs after a restart (grace window)", () => {
  it("runs once when it fell due inside the grace window", async () => {
    const made = await schedule({ runAt: iso(10) });
    // The app was down from minute 5 to minute 55: 45 minutes late.
    await tickAt(55);
    await tickAt(56);
    expect(stateOf(made.id)).toMatchObject({
      state: "done",
      lastResult: "applied",
    });
    expect(scheduleChangeSets()).toBe(1);
    expect(await maxPlayers()).toBe("7");
  });

  it("marks a run missed outside the grace window and writes nothing", async () => {
    const made = await schedule({ runAt: iso(10), revertAt: iso(400) });
    await tickAt(10 + GRACE_MS / MINUTE + 1);
    expect(stateOf(made.id)).toMatchObject({
      state: "missed",
      lastResult: "missed",
      lastChangeSetId: null,
      revertDueAt: null,
    });
    expect(await maxPlayers()).toBe("30");
    expect(scheduleChangeSets()).toBe(0);
    const events = await scheduleEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "schedule.run", actor: "system" });
    expect(events[0]?.data).toMatchObject({ result: "missed", due: iso(10) });
  });

  it("marks a revert missed outside the grace window", async () => {
    const made = await schedule({ runAt: iso(10), revertAt: iso(20) });
    await tickAt(11);
    await tickAt(20 + GRACE_MS / MINUTE + 1);
    expect(stateOf(made.id)).toMatchObject({
      state: "done",
      lastRevertResult: "missed",
    });
    expect(await maxPlayers()).toBe("7");
  });
});

describe("cron schedules", () => {
  it("runs on its pattern and reverts minutes after each run", async () => {
    const made = await schedule({
      cron: "0 * * * *",
      timezone: "Europe/Lisbon",
      revertAfterMinutes: 30,
    });
    expect(made).toMatchObject({ kind: "cron", nextRunAt: iso(60) });
    await tickAt(60.5);
    expect(await maxPlayers()).toBe("7");
    expect(stateOf(made.id)).toMatchObject({
      state: "active",
      lastRunAt: iso(60),
      nextRunAt: iso(120),
      revertDueAt: iso(90),
    });
    await tickAt(91);
    expect(await maxPlayers()).toBe("30");
    expect(stateOf(made.id).lastRevertResult).toBe("applied");
    await tickAt(120.5);
    expect(await maxPlayers()).toBe("7");
    expect(scheduleChangeSets()).toBe(3);
  });

  it("keeps the revert a run still owes when the next run comes first", async () => {
    // Hourly with a 90-minute revert: the 12:00 run comes before the 12:30
    // revert of the 11:00 run, finds the values already there, and must
    // leave that revert and the values from before 11:00 as they are.
    const made = await schedule({ cron: "0 * * * *", revertAfterMinutes: 90 });
    await tickAt(60.5);
    expect(await maxPlayers()).toBe("7");
    expect(stateOf(made.id).revertDueAt).toBe(iso(150));
    await tickAt(120.5);
    expect(stateOf(made.id)).toMatchObject({
      lastRunAt: iso(120),
      lastResult: "no_change",
      revertDueAt: iso(150),
      nextRunAt: iso(180),
    });
    await tickAt(150.5);
    expect(await maxPlayers()).toBe("30");
    expect(stateOf(made.id)).toMatchObject({
      revertDueAt: null,
      lastRevertResult: "applied",
    });
    // The next run starts the cycle again with a revert of its own.
    await tickAt(180.5);
    expect(await maxPlayers()).toBe("7");
    expect(stateOf(made.id).revertDueAt).toBe(iso(270));
    const events = await scheduleEvents();
    expect(events.map((row) => row.type)).toEqual([
      "schedule.run",
      "schedule.run",
      "schedule.reverted",
      "schedule.run",
    ]);
  });

  it("writes back the values from before the first run, not a later run's", async () => {
    const made = await schedule({ cron: "0 * * * *", revertAfterMinutes: 90 });
    await tickAt(60.5);
    // Someone changes the value outside the app before the next run.
    const from = `${INT_SETTING}=7`;
    await editOutside(
      t.servers.rootA,
      PALWORLD_SETTINGS,
      from,
      `${INT_SETTING}=20`,
    );
    await tickAt(120.5);
    expect(await maxPlayers()).toBe("7");
    expect(stateOf(made.id)).toMatchObject({
      lastResult: "applied",
      revertDueAt: iso(150),
    });
    await tickAt(150.5);
    expect(await maxPlayers()).toBe("30");
  });

  it("records an unexpected error as failed and moves on to the next run", async () => {
    const made = await schedule({ cron: "0 * * * *" });
    const create = vi
      .spyOn(t.app.ctx.changes, "create")
      .mockRejectedValueOnce(new Error("unexpected"));
    await tickAt(60.5);
    expect(stateOf(made.id)).toMatchObject({
      state: "active",
      lastRunAt: iso(60),
      lastResult: "failed",
      nextRunAt: iso(120),
    });
    // Not retried at the next tick: it waits for its next occurrence.
    await tickAt(61);
    expect(create).toHaveBeenCalledTimes(1);
    const events = await scheduleEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      result: "failed",
      error: "internal",
    });
    create.mockRestore();
    await tickAt(120.5);
    expect(stateOf(made.id).lastResult).toBe("applied");
    expect(await maxPlayers()).toBe("7");
  });

  it("runs once for many occurrences missed while the app was down", async () => {
    const made = await schedule({ cron: "0 * * * *" });
    // Down for five hours: the 15:00 run is 10 minutes late, the rest older.
    await tickAt(310);
    expect(stateOf(made.id)).toMatchObject({
      state: "active",
      lastRunAt: iso(300),
      lastResult: "applied",
      nextRunAt: iso(360),
    });
    expect(scheduleChangeSets()).toBe(1);
  });

  it("refuses a pattern that runs more often than every 5 minutes", async () => {
    const api = apiOf(t.app, t.owner);
    const base = {
      server: t.servers.a,
      name: "too often",
      edits: [{ settingKey: INT_SETTING, value: 7 }],
    };
    const cases: Record<string, unknown>[] = [
      { cron: "* * * * *" },
      // P9 R4: an hour between the next three runs, one minute later on.
      { cron: "0,59 0,12,23 * * *", timezone: "UTC" },
      { cron: "not a pattern" },
      { cron: "0 * * * *", timezone: "Mars/Olympus" },
      { cron: "0 * * * *", revertAt: iso(90) },
      { runAt: iso(10), cron: "0 * * * *" },
      { runAt: iso(-10) },
      { runAt: iso(10), revertAt: iso(5) },
      { runAt: iso(10), revertAfterMinutes: 5 },
      {},
    ];
    for (const extra of cases) {
      const response = await api.post("/api/v1/schedules", {
        ...base,
        ...extra,
      });
      expect(response.statusCode, JSON.stringify(extra)).toBe(400);
    }
    const unknown = await api.post("/api/v1/schedules", {
      ...base,
      runAt: iso(10),
      edits: [{ settingKey: "NoSuchSetting", value: 1 }],
    });
    expect(unknown.statusCode).toBeGreaterThanOrEqual(400);
    expect(unknown.statusCode).toBeLessThan(500);
    const rows = t.app.ctx.store.sqlite
      .prepare("SELECT count(*) AS n FROM schedules")
      .get() as { n: number };
    expect(rows.n).toBe(0);
  });
});

describe("the Free plan pauses schedules", () => {
  it("neither runs nor reverts on Free and resumes when Paid returns", async () => {
    const reverting = await schedule({ runAt: iso(10), revertAt: iso(40) });
    await tickAt(11);
    expect(await maxPlayers()).toBe("7");
    const later = await schedule({
      runAt: iso(50),
      edits: [{ settingKey: INT_SETTING, value: 9 }],
    });

    await toFree(t.app, t.owner);
    await tickAt(45);
    expect(stateOf(reverting.id)).toMatchObject({
      state: "paused",
      pausedReason: "paid",
      revertDueAt: iso(40),
    });
    expect(stateOf(later.id).state).toBe("paused");
    expect(await maxPlayers()).toBe("7");
    const free = await call(t.app, t.owner, "GET", "/api/v1/schedules");
    expect(free.statusCode).toBe(402);

    await tickAt(55);
    expect(await maxPlayers()).toBe("7");

    await toPaid(t.app, t.owner);
    // Still inside the grace window: the revert of minute 40 and the run of
    // minute 50 both happen now, the revert first.
    await tickAt(58);
    expect(stateOf(reverting.id)).toMatchObject({
      state: "done",
      lastRevertResult: "applied",
    });
    expect(stateOf(later.id)).toMatchObject({
      state: "done",
      lastResult: "applied",
    });
    expect(await maxPlayers()).toBe("9");
  });

  it("marks a run missed when Paid returns after the grace window", async () => {
    const made = await schedule({ runAt: iso(10) });
    await toFree(t.app, t.owner);
    await tickAt(20);
    expect(stateOf(made.id).state).toBe("paused");
    await toPaid(t.app, t.owner);
    await tickAt(10 + GRACE_MS / MINUTE + 5);
    expect(stateOf(made.id)).toMatchObject({
      state: "missed",
      lastResult: "missed",
    });
    expect(await maxPlayers()).toBe("30");
  });
});

describe("who a schedule acts as", () => {
  it("fails a run whose author lost write access to the server", async () => {
    const response = await call(t.app, t.editor, "POST", "/api/v1/schedules", {
      server: t.servers.a,
      name: "editor's",
      edits: [{ settingKey: INT_SETTING, value: 7 }],
      runAt: iso(10),
    });
    expect(response.statusCode).toBe(201);
    const id = response.json<{ id: string }>().id;
    const grants = await call(
      t.app,
      t.owner,
      "PUT",
      `/api/v1/users/${t.editor.userId}/grants`,
      { servers: [] },
    );
    expect(grants.statusCode).toBe(200);
    await tickAt(11);
    expect(stateOf(id)).toMatchObject({
      state: "done",
      lastResult: "failed",
      lastChangeSetId: null,
    });
    expect(await maxPlayers()).toBe("30");
    const events = await scheduleEvents();
    expect(events[0]?.data).toMatchObject({
      result: "failed",
      error: "author_cannot_write",
    });
  });

  it("lists only the schedules of servers the caller may see", async () => {
    await schedule({ runAt: iso(10) });
    await schedule({ runAt: iso(10), server: t.servers.b });
    const list = async (who: typeof t.owner) => {
      const response = await call(t.app, who, "GET", "/api/v1/schedules");
      expect(response.statusCode).toBe(200);
      return response
        .json<{ items: { serverId: string }[] }>()
        .items.map((item) => item.serverId)
        .sort();
    };
    expect(await list(t.owner)).toEqual([t.servers.a, t.servers.b]);
    expect(await list(t.editor)).toEqual([t.servers.a]);
    expect(await list(t.viewer)).toEqual([t.servers.a]);
    expect(await list(t.loner)).toEqual([]);
  });

  /** An Enshrouded server: Palworld's secrets are panel-managed (#45). */
  async function enshrouded(): Promise<string> {
    const root = await enshroudedFolder(t.base, "e");
    return addServer(apiOf(t.app, t.owner), "demo-e", root);
  }

  it("masks the value of a secret setting in every answer", async () => {
    const made = await schedule({
      server: await enshrouded(),
      runAt: iso(10),
      edits: [{ settingKey: ENSHROUDED_SECRET, value: "hunter-2-secret" }],
    });
    expect(JSON.stringify(made)).not.toContain("hunter-2-secret");
    const one = await apiOf(t.app, t.owner).get(`/api/v1/schedules/${made.id}`);
    expect(one.body).not.toContain("hunter-2-secret");
    const stored = t.app.ctx.store.sqlite
      .prepare("SELECT payload_enc FROM schedules WHERE id = ?")
      .get(made.id) as { payload_enc: string };
    expect(stored.payload_enc).not.toContain("hunter-2-secret");
  });

  it("masks every value when the server's pack is no longer known", async () => {
    const server = await enshrouded();
    const made = await schedule({
      server,
      runAt: iso(10),
      edits: [
        { settingKey: ENSHROUDED_SECRET, value: "hunter-2-secret" },
        { settingKey: "userGroups.slot1.reservedSlots", value: 2 },
      ],
    });
    // A pack id this image no longer ships: which settings are secret is
    // unknown, so nothing is shown in clear.
    t.app.ctx.store.sqlite
      .prepare("UPDATE servers SET pack_id = 'retired-pack' WHERE id = ?")
      .run(server);
    const one = await apiOf(t.app, t.owner).get(`/api/v1/schedules/${made.id}`);
    expect(one.statusCode).toBe(200);
    expect(one.body).not.toContain("hunter-2-secret");
    expect(one.json<ScheduleBody>().edits).toEqual([
      { settingKey: ENSHROUDED_SECRET, value: SECRET_MASK },
      { settingKey: "userGroups.slot1.reservedSlots", value: SECRET_MASK },
    ]);
  });

  it("removes a schedule, and a revert still due is dropped", async () => {
    const made = await schedule({ runAt: iso(10), revertAt: iso(40) });
    await tickAt(11);
    const removed = await apiOf(t.app, t.owner).delete(
      `/api/v1/schedules/${made.id}`,
    );
    expect(removed.statusCode).toBe(204);
    await tickAt(41);
    expect(await maxPlayers()).toBe("7");
    const again = await apiOf(t.app, t.owner).get(
      `/api/v1/schedules/${made.id}`,
    );
    expect(again.statusCode).toBe(404);
    expect(again.json()).toEqual({ error: "schedule_not_found" });
  });
});

describe("P10-A regression guards for schedules", () => {
  const launchText = () => fileText(t.servers.rootA, "dialwarden-args.txt");

  // G3.6: a scheduled value with a command never reaches the launch file.
  it("G3.6 writes no command a schedule carries into a launch value", async () => {
    const before = await launchText();
    const response = await apiOf(t.app, t.owner).post("/api/v1/schedules", {
      server: t.servers.a,
      name: "shell",
      edits: [{ settingKey: "Launch.ServerName", value: "Name; touch /x" }],
      runAt: iso(10),
    });
    if (response.statusCode === 201) {
      const id = response.json<{ id: string }>().id;
      await tickAt(11);
      expect(stateOf(id)).toMatchObject({ lastResult: "failed" });
      const events = await scheduleEvents();
      expect(events[0]?.data).toMatchObject({ result: "failed" });
    } else {
      expect(response.statusCode).toBe(422);
    }
    expect(await launchText()).toBe(before);
  });

  // G4.1 (P9-C B1): a secret that comes back as its mask is no edit, so the
  // mask is never written into the file.
  it("G4.1 never schedules or writes a secret's mask", async () => {
    const onlyMask = await apiOf(t.app, t.owner).post("/api/v1/schedules", {
      server: t.servers.a,
      name: "mask",
      edits: [{ settingKey: "AdminPassword", value: SECRET_MASK }],
      runAt: iso(10),
    });
    expect(onlyMask.statusCode).toBe(422);
    expect(onlyMask.json()).toMatchObject({ error: "no_change" });
    const both = await schedule({
      runAt: iso(10),
      edits: [
        { settingKey: "AdminPassword", value: SECRET_MASK },
        { settingKey: INT_SETTING, value: 9 },
      ],
    });
    expect(both.edits.map((edit) => edit.settingKey)).toEqual([INT_SETTING]);
    await tickAt(11);
    expect(await maxPlayers()).toBe("9");
    const text = await fileText(t.servers.rootA, PALWORLD_SETTINGS);
    expect(text).not.toContain(SECRET_MASK);
  });

  // G6.2: on Free a schedule is neither made nor removed.
  it("G6.2 makes and removes no schedule on Free", async () => {
    const kept = await schedule({ runAt: iso(30) });
    const rows = () =>
      (
        t.app.ctx.store.sqlite
          .prepare("SELECT count(*) AS n FROM schedules")
          .get() as { n: number }
      ).n;
    await toFree(t.app, t.owner);
    try {
      const made = await call(t.app, t.owner, "POST", "/api/v1/schedules", {
        server: t.servers.a,
        name: "free",
        edits: [{ settingKey: INT_SETTING, value: 7 }],
        runAt: iso(10),
      });
      expect(made.statusCode).toBe(402);
      expect(rows()).toBe(1);
      const removed = await call(
        t.app,
        t.owner,
        "DELETE",
        `/api/v1/schedules/${kept.id}`,
      );
      expect(removed.statusCode).toBe(402);
      expect(rows()).toBe(1);
    } finally {
      await toPaid(t.app, t.owner);
    }
  });

  // G7.4: a schedule runs as its author of the moment: a deleted author or
  // one demoted to viewer changes nothing.
  it("G7.4 runs nothing for a deleted or demoted author", async () => {
    const byEditor = async (name: string) => {
      const response = await call(
        t.app,
        t.editor,
        "POST",
        "/api/v1/schedules",
        {
          server: t.servers.a,
          name,
          edits: [{ settingKey: INT_SETTING, value: 7 }],
          runAt: iso(10),
        },
      );
      expect(response.statusCode).toBe(201);
      return response.json<{ id: string }>().id;
    };
    const demoted = await byEditor("demoted");
    const role = await call(
      t.app,
      t.owner,
      "PUT",
      `/api/v1/users/${t.editor.userId}/role`,
      { role: "viewer" },
    );
    expect(role.statusCode).toBe(200);
    await tickAt(11);
    expect(stateOf(demoted)).toMatchObject({ lastResult: "failed" });
    expect(await maxPlayers()).toBe("30");

    const author = await inviteAndAccept(t.app, t.owner, "editor", [
      { server: t.servers.a, level: "write" },
    ]);
    const response = await call(t.app, author, "POST", "/api/v1/schedules", {
      server: t.servers.a,
      name: "gone",
      edits: [{ settingKey: INT_SETTING, value: 8 }],
      runAt: iso(20),
    });
    expect(response.statusCode).toBe(201);
    const gone = response.json<{ id: string }>().id;
    const removed = await call(
      t.app,
      t.owner,
      "DELETE",
      `/api/v1/users/${author.userId}`,
    );
    expect(removed.statusCode).toBe(204);
    await tickAt(21);
    const after = t.app.ctx.schedules.get(gone) as unknown as
      ScheduleBody | undefined;
    if (after !== undefined) {
      expect(after).toMatchObject({ lastResult: "failed" });
    }
    expect(await maxPlayers()).toBe("30");
  });
});
