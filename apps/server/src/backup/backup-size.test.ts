// Gate 2 N24: one backup has one size. The Backup page (the list) and the
// backup.done activity event both give the database copy plus the snapshot
// blobs (backupSize); the event gave the database alone before.
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, teamFixture, type TeamFixture } from "../../test/team.js";
import { backupsDir, readManifest } from "./engine.js";

let t: TeamFixture;

beforeEach(async () => {
  t = await teamFixture();
});

afterEach(async () => {
  await t.current.close();
});

describe("the size of a backup (N24)", () => {
  it("is the same on the Backup page and in its activity event", async () => {
    const made = await call(t.app, t.owner, "POST", "/api/v1/system/backups");
    expect(made.statusCode).toBe(201);
    const id = made.json<{ id: string }>().id;

    const listed = await call(t.app, t.owner, "GET", "/api/v1/system/backups");
    const item = listed
      .json<{ items: { id: string; sizeBytes: number; blobCount: number }[] }>()
      .items.find((entry) => entry.id === id);
    // The servers' import snapshots are in it, so the blobs count.
    expect(item?.blobCount).toBeGreaterThan(0);

    const events = await call(
      t.app,
      t.owner,
      "GET",
      "/api/v1/activity?type=backup.done",
    );
    const event = events
      .json<{ items: { data: { id: string; sizeBytes: number } }[] }>()
      .items.find((entry) => entry.data.id === id);
    expect(event?.data.sizeBytes).toBe(item?.sizeBytes);
    // #53 T1: the size is the database copy plus every blob, as the
    // backup's own manifest records them.
    const manifest = await readManifest(
      join(backupsDir(t.app.ctx.store.dataDir), id),
    );
    expect(manifest.blobs.length).toBeGreaterThan(0);
    const blobBytes = manifest.blobs.reduce((sum, blob) => sum + blob.size, 0);
    expect(blobBytes).toBeGreaterThan(0);
    expect(item?.sizeBytes).toBe(manifest.database.size + blobBytes);
  });
});
