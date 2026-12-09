// Gate 2 N19: people appear by their display name (Profile: "How you
// appear in the activity log"), never by their e-mail address, in History,
// Activity and the change reports, the Discord text included. A rename
// shows at once. A gone user whose stored label is an address shows as
// "Former user". The audit log keeps its own labels.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { activityOf, apiOf, change, history } from "../../test/servers.js";
import {
  call,
  INT_SETTING,
  teamFixture,
  type TeamFixture,
} from "../../test/team.js";
import { eq } from "drizzle-orm";
import { auditActors, users } from "../db/schema.js";
import { actorLabels, FORMER_USER, neutralLabel } from "./labels.js";

let t: TeamFixture;

beforeEach(async () => {
  t = await teamFixture();
});

afterEach(async () => {
  await t.current.close();
});

describe("display labels (Gate 2 N19)", () => {
  it("names the author, never their e-mail, in History, Activity and reports", async () => {
    const editor = apiOf(t.app, t.editor);
    await change(editor, t.servers.a, { [INT_SETTING]: 21 });

    const entries = (await history(editor, t.servers.a)).entries;
    expect(entries[0]?.author).toBe(t.editor.name);
    const events = await activityOf(editor, t.servers.a);
    const mine = events.filter((event) => event.actor === t.editor.name);
    expect(mine.length).toBeGreaterThan(0);

    const report = await call(t.app, t.owner, "GET", "/api/v1/reports/changes");
    expect(report.statusCode).toBe(200);
    const body = report.json<{
      markdown: string;
      discord: { content: string };
    }>();
    for (const text of [report.body, body.markdown]) {
      expect(text).toContain(t.editor.name);
    }
    // The Discord text names no author; it never carries an address either.
    for (const text of [report.body, body.markdown, body.discord.content]) {
      expect(text).not.toContain(t.editor.email);
      expect(text).not.toContain(t.owner.email);
    }
  });

  it("shows a new display name at once", async () => {
    const renamed = await call(
      t.app,
      t.editor,
      "PATCH",
      "/api/v1/auth/profile",
      {
        name: "Edda Editor",
      },
    );
    expect(renamed.statusCode).toBe(200);
    await change(apiOf(t.app, t.editor), t.servers.a, { [INT_SETTING]: 22 });
    const entries = (await history(apiOf(t.app, t.owner), t.servers.a)).entries;
    expect(entries[0]?.author).toBe("Edda Editor");
  });

  it("never shows a stored e-mail label of a gone user", () => {
    const gone = randomUUID();
    t.app.ctx.store.db
      .insert(auditActors)
      .values({ id: gone, label: "gone@dialwarden.test", erased: 0 })
      .run();
    const labels = actorLabels(t.app.ctx.store, [
      gone,
      t.owner.userId,
      "system",
    ]);
    expect(labels.get(gone)).toBe(FORMER_USER);
    expect(labels.get(t.owner.userId)).toBe("Owner");
    expect(labels.get("system")).toBe("system");
  });

  // #53 N19-A: no name, or a name that is an address, never shows an
  // address: a neutral label from the user id. The Audit log keeps it.
  for (const name of ["", "a@b.example"]) {
    it(`shows a neutral label for the name ${JSON.stringify(name)}`, async () => {
      t.app.ctx.store.db
        .update(users)
        .set({ name })
        .where(eq(users.id, t.editor.userId))
        .run();
      const neutral = neutralLabel(t.editor.userId);
      expect(neutral).toMatch(/^User [0-9a-f-]{6}$/);
      const channel = await call(
        t.app,
        t.owner,
        "POST",
        "/api/v1/notifications/channels",
        {
          name: "Bell",
          enabled: true,
          types: ["change.applied"],
          settings: { kind: "in_app" },
        },
      );
      expect(channel.statusCode, channel.body).toBe(201);
      await change(apiOf(t.app, t.editor), t.servers.a, { [INT_SETTING]: 23 });
      await t.app.ctx.notifications.idle();

      const entries = (await history(apiOf(t.app, t.owner), t.servers.a))
        .entries;
      expect(entries[0]?.author).toBe(neutral);
      const report = await call(
        t.app,
        t.owner,
        "GET",
        "/api/v1/reports/changes",
      );
      const body = report.json<{
        markdown: string;
        discord: { content: string };
      }>();
      const inbox = await call(t.app, t.owner, "GET", "/api/v1/notifications");
      const activity = await call(
        t.app,
        t.owner,
        "GET",
        `/api/v1/activity?server=${t.servers.a}`,
      );
      expect(body.markdown).toContain(neutral);
      expect(inbox.body).toContain(`By ${neutral}, `);
      expect(activity.body).toContain(neutral);
      for (const text of [
        report.body,
        body.markdown,
        body.discord.content,
        inbox.body,
        activity.body,
        JSON.stringify(entries),
      ]) {
        expect(text).not.toContain(t.editor.email);
        expect(text).not.toContain("a@b.example");
        expect(text).not.toContain(t.editor.email.split("@")[0] ?? "-");
      }
      // The Audit log still names the person by their address.
      const audit = await call(t.app, t.owner, "GET", "/api/v1/audit");
      expect(audit.body).toContain(t.editor.email);
    });
  }
});
