// The Enshrouded status (dev fleet design 5.1a): the shipped pack's A2S probe
// resolves to the query port of enshrouded_server.json on the server's
// connection host, a query port that answers reads as running, a closed one
// as stopped and a silent one as unknown. The A2S query is status only, so
// the pack runs no hook action of its own. The game's query port is played
// by a local UDP socket with A2S reply bytes written for this test.
import { createSocket, type Socket } from "node:dgram";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { loadPacks } from "@dialwarden/packs-schema/node";
import type { JsonValue, Pack, Probe } from "@dialwarden/packs-schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  packActions,
  probeActions,
  probeClients,
  probeOptions,
  type ControlContext,
} from "./control.js";

const PACKS = fileURLToPath(new URL("../../../../packs/", import.meta.url));
function loadEnshrouded(): Pack {
  const pack = loadPacks(PACKS).packs.get("enshrouded");
  if (pack === undefined) throw new Error("the enshrouded pack is missing");
  return pack;
}

const enshrouded = loadEnshrouded();

const NUL = String.fromCharCode(0);
const LOOPBACK = "127.0.0.1";

const context = (
  values: { readonly [key: string]: JsonValue },
  host: string | null,
): ControlContext => ({
  values: (name) => new Map(Object.entries(values)).get(name),
  secret: () => {
    throw new Error("the A2S probe has no password");
  },
  ...(host === null ? {} : { host }),
  timeouts: { connectMs: 1_000, readMs: 1_000 },
});

/**
 * An A2S_INFO reply: 5 of 16 players, no bots, a dedicated Windows server.
 * The count differs from the player list on purpose: the probe reports the
 * list (A2S_PLAYER), never the INFO count.
 */
function infoReply(): Buffer {
  const head = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x49, 0x11]);
  const strings = ["Embervale", "Embervale", "enshrouded", "Enshrouded"].map(
    (text) => Buffer.from(`${text}${NUL}`, "latin1"),
  );
  // App id (2 bytes, too short for 2278520, so the game sends 0), players 5,
  // max 16, bots 0, then the server type, environment, visibility and VAC.
  const tail = Buffer.from([0x00, 0x00, 0x05, 0x10, 0x00, 0x64, 0x77, 0, 0]);
  return Buffer.concat([head, ...strings, tail]);
}

/** An A2S_PLAYER reply listing 3 players. */
function playerReply(): Buffer {
  const head = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x44, 0x03]);
  const entries = [0, 1, 2].map((index) => {
    const time = Buffer.alloc(4);
    time.writeFloatLE(600 + index, 0);
    return Buffer.concat([
      Buffer.from([index]),
      Buffer.from(`Flameborn${index}${NUL}`, "latin1"),
      Buffer.alloc(4),
      time,
    ]);
  });
  return Buffer.concat([head, ...entries]);
}

/** A UDP socket on loopback; answering decides whether it replies. */
async function queryPort(answering: boolean): Promise<Socket> {
  const socket = createSocket("udp4");
  socket.on("message", (message, peer) => {
    if (!answering) return;
    const type = message.length > 4 ? message[4] : 0;
    if (type === 0x54) socket.send(infoReply(), peer.port, peer.address);
    if (type === 0x55) socket.send(playerReply(), peer.port, peer.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, LOOPBACK, resolve));
  return socket;
}

const portOf = (socket: Socket) => (socket.address() as AddressInfo).port;
const close = (socket: Socket) =>
  new Promise<void>((resolve) => socket.close(() => resolve()));

/** The status of the Enshrouded pack's own probes, as the hook service asks. */
async function status(port: number) {
  const clients = await probeClients(
    enshrouded,
    undefined,
    context({ queryPort: port }, LOOPBACK),
  );
  expect(clients.map((client) => client.kind)).toEqual(["a2s"]);
  return (clients[0] as (typeof clients)[number]).probe();
}

describe("Enshrouded status through A2S", () => {
  let answering: Socket;
  let silent: Socket;

  beforeAll(async () => {
    answering = await queryPort(true);
    silent = await queryPort(false);
  });

  afterAll(async () => {
    await close(answering);
    await close(silent);
  });

  it("queries the queryPort of enshrouded_server.json on the connection host", async () => {
    const probe = enshrouded.probes[0] as Probe;
    const resolved = await probeOptions({
      probe,
      context: context({ queryPort: 15_637 }, "embervale-enshrouded"),
    });
    // The query port itself: no offset, unlike Valheim's game port plus one.
    expect(resolved).toEqual({
      kind: "a2s",
      options: {
        host: "embervale-enshrouded",
        port: 15_637,
        players: true,
        connectMs: 1_000,
        readMs: 1_000,
      },
    });
  });

  it("follows a changed queryPort and a per-server port override", async () => {
    const probe = enshrouded.probes[0] as Probe;
    const moved = await probeOptions({
      probe,
      context: context({ queryPort: 16_000 }, "embervale-enshrouded"),
    });
    expect(moved?.options).toMatchObject({ port: 16_000 });
    const override = await probeOptions({
      probe,
      override: { host: "10.0.4.8", port: 17_000 },
      context: context({ queryPort: 15_637 }, "embervale-enshrouded"),
    });
    expect(override?.options).toMatchObject({ host: "10.0.4.8", port: 17_000 });
  });

  it("needs a host, so a Local server without an override stays unknown", async () => {
    const values = { queryPort: 15_637 };
    const sftp = await probeClients(
      enshrouded,
      undefined,
      context(values, "embervale-enshrouded"),
    );
    expect(sftp.map((client) => client.kind)).toEqual(["a2s"]);
    const local = await probeClients(
      enshrouded,
      undefined,
      context(values, null),
    );
    expect(local).toEqual([]);
  });

  it("reads an answering query port as running, with its players", async () => {
    // INFO says 5, the player list has 3: the list is the count reported.
    expect(await status(portOf(answering))).toEqual({
      state: "running",
      players: 3,
    });
  });

  it("reads a closed query port as stopped", async () => {
    const gone = await queryPort(false);
    const port = portOf(gone);
    await close(gone);
    expect((await status(port)).state).toBe("stopped");
  });

  it("reads a silent query port as unknown, never stopped", async () => {
    expect(await status(portOf(silent))).toEqual({ state: "unknown" });
  });

  it("runs no hook action of its own: the A2S query is status only", () => {
    expect(enshrouded.probes.map((probe) => probeActions(probe))).toEqual([[]]);
    expect(enshrouded.hooksSupported).toEqual([]);
    expect(packActions(enshrouded)).toEqual([]);
  });
});
