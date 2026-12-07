// P10-A N3 and X1: every control client resolves its host once, refuses it
// before any connection when the name is a numeric IPv4 spelling or
// resolves to a link-local (metadata), unspecified, multicast or broadcast
// address, and then connects to the checked address only. node:net,
// node:dgram and undici are wrapped so the tests can count every
// connection a client starts; the resolver is the test seam the clients
// take (ControlNetwork.resolve), so no real DNS is asked.
import { createSocket as realCreateSocket } from "node:dgram";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { pinHost, type Resolver } from "./address.js";
import { A2sProbe } from "./a2s.js";
import { DockerProxy } from "./docker-proxy.js";
import { PalworldRest } from "./palworld-rest.js";
import { RustWebRcon } from "./rust-webrcon.js";
import { SourceRcon } from "./source-rcon.js";
import { Telnet7dtd } from "./telnet-7dtd.js";
import { isControlError, usableHost, type GameControl } from "./types.js";

const started = vi.hoisted(() => ({ tcp: 0, udp: 0, http: 0, ws: 0 }));

vi.mock("node:net", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:net")>();
  return {
    ...real,
    connect: (...args: Parameters<typeof real.connect>) => {
      started.tcp += 1;
      return real.connect(...args);
    },
  };
});

vi.mock("node:dgram", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:dgram")>();
  return {
    ...real,
    createSocket: (...args: Parameters<typeof real.createSocket>) => {
      started.udp += 1;
      return real.createSocket(...args);
    },
  };
});

vi.mock("undici", async (importOriginal) => {
  const real = await importOriginal<typeof import("undici")>();
  return {
    ...real,
    fetch: (...args: Parameters<typeof real.fetch>) => {
      started.http += 1;
      return real.fetch(...args);
    },
    WebSocket: class extends real.WebSocket {
      constructor(...args: ConstructorParameters<typeof real.WebSocket>) {
        started.ws += 1;
        super(...args);
      }
    },
  };
});

const METADATA = "169.254.169.254";
/** The numeric spellings of P10-A N3 (169.254.169.254 and 127.0.0.1). */
const NUMERIC = [
  "2852039166",
  "0xA9FEA9FE",
  "0251.0376.0251.0376",
  "169.254.43518",
  "0x7f.1",
];
const USABLE = ["10.0.0.5", "game.example.com", "my-host"];

/** The test DNS: meta.test is the metadata service, the rest a LAN. */
const answers = new Map<string, string[]>([
  ["meta.test", [METADATA]],
  ["mixed.test", ["10.0.0.5", METADATA]],
  ["zero.test", ["0.0.0.0"]],
  ["mapped.test", [`::ffff:${METADATA}`]],
  ["game.example.com", ["10.0.0.5"]],
  ["my-host", ["192.168.1.20"]],
]);
const asked: string[] = [];
const resolve: Resolver = (host) => {
  asked.push(host);
  const found = answers.get(host);
  return found === undefined
    ? Promise.reject(new Error("ENOTFOUND"))
    : Promise.resolve(found);
};

beforeEach(() => {
  asked.length = 0;
  started.tcp = 0;
  started.udp = 0;
  started.http = 0;
  started.ws = 0;
});

const connections = () => started.tcp + started.udp + started.http + started.ws;

describe("usableHost (N3)", () => {
  it.each(NUMERIC)("refuses the numeric IPv4 spelling %s", (host) => {
    expect(usableHost(host)).toBe(false);
  });

  it.each(USABLE)("still accepts %s", (host) => {
    expect(usableHost(host)).toBe(true);
  });

  it.each(["db1.lan", "server-2", "a1.example.org", "x0.example"])(
    "accepts names with digits that are not numeric spellings: %s",
    (host) => {
      expect(usableHost(host)).toBe(true);
    },
  );
});

describe("pinHost (X1)", () => {
  it.each(["meta.test", "mixed.test", "zero.test", "mapped.test"])(
    "refuses %s, which resolves to an address that is not usable",
    async (host) => {
      await expect(pinHost(host, { resolve })).rejects.toMatchObject({
        code: "Refused",
      });
    },
  );

  it.each(NUMERIC)("refuses %s without asking the resolver", async (host) => {
    await expect(pinHost(host, { resolve })).rejects.toMatchObject({
      code: "Refused",
    });
    expect(asked).toEqual([]);
  });

  it("pins the checked addresses of a LAN name", async () => {
    const pinned = await pinHost("game.example.com", { resolve });
    expect(pinned.addresses).toEqual(["10.0.0.5"]);
    const looked = await new Promise<string>((done, fail) => {
      pinned.lookup("game.example.com", {}, (error, address) => {
        if (error) fail(error);
        else done(address as string);
      });
    });
    expect(looked).toBe("10.0.0.5");
  });

  it("keeps private and loopback literals without asking the resolver", async () => {
    for (const host of ["10.0.0.5", "127.0.0.1", "::1"]) {
      expect((await pinHost(host, { resolve })).addresses).toEqual([host]);
    }
    expect(asked).toEqual([]);
  });

  it("answers Connection for a name that does not resolve", async () => {
    await expect(pinHost("nowhere.test", { resolve })).rejects.toMatchObject({
      code: "Connection",
    });
  });
});

/** Every control client, built for one host and port. */
const CLIENTS: {
  readonly name: string;
  readonly make: (host: string, port: number) => GameControl | A2sProbe;
  /** An action that must throw, where the client has one. */
  readonly act?: (client: GameControl | A2sProbe) => Promise<unknown>;
}[] = [
  {
    name: "Source RCON",
    make: (host, port) =>
      new SourceRcon({
        host,
        port,
        password: "synthetic",
        allow: ["saveworld"],
        saveCommand: "saveworld",
        connectMs: 500,
        readMs: 500,
        resolve,
      }),
    act: (client) => (client as SourceRcon).save(),
  },
  {
    name: "7 Days to Die telnet",
    make: (host, port) =>
      new Telnet7dtd({
        host,
        port,
        password: "synthetic",
        allow: ["saveworld"],
        saveCommand: "saveworld",
        connectMs: 500,
        readMs: 500,
        resolve,
      }),
    act: (client) => (client as Telnet7dtd).save(),
  },
  {
    name: "A2S",
    make: (host, port) =>
      new A2sProbe({ host, port, connectMs: 500, readMs: 500, resolve }),
  },
  {
    name: "Rust WebRCON",
    make: (host, port) =>
      new RustWebRcon({
        host,
        port,
        password: "synthetic",
        allow: ["server.save"],
        saveCommand: "server.save",
        connectMs: 500,
        readMs: 500,
        resolve,
      }),
    act: (client) => (client as RustWebRcon).save(),
  },
  {
    name: "Palworld REST",
    make: (host, port) =>
      new PalworldRest({
        host,
        port,
        user: "admin",
        password: "synthetic",
        connectMs: 500,
        readMs: 500,
        resolve,
      }),
    act: (client) => (client as PalworldRest).save(),
  },
  {
    name: "Docker proxy",
    make: (host, port) =>
      new DockerProxy({
        url: `http://${host}:${port}`,
        containerLabel: "com.example.game=x",
        connectMs: 500,
        readMs: 500,
        resolve,
      }),
    act: (client) => (client as DockerProxy).stop(),
  },
];

const REFUSED_HOSTS = ["meta.test", "mixed.test", ...NUMERIC];

/**
 * The hosts a client must refuse. The Docker proxy takes a URL, and the URL
 * parser turns http://0x7f.1 into http://127.0.0.1, a loopback proxy it
 * allows like any spelling of it; the metadata spellings it still refuses.
 */
const refusedFor = (name: string) =>
  name === "Docker proxy"
    ? REFUSED_HOSTS.filter((host) => host !== "0x7f.1")
    : REFUSED_HOSTS;

describe("every control client refuses before connecting (N3, X1)", () => {
  for (const client of CLIENTS) {
    it.each(refusedFor(client.name))(`${client.name}: %s`, async (host) => {
      let made: GameControl | A2sProbe;
      try {
        made = client.make(host, 27015);
      } catch (error) {
        // The Docker proxy checks its URL when it is built; the URL parser
        // reads a numeric spelling as the address it stands for.
        expect(isControlError(error, "Refused")).toBe(true);
        expect(connections()).toBe(0);
        return;
      }
      if (client.act !== undefined) {
        await expect(client.act(made)).rejects.toMatchObject({
          code: "Refused",
        });
      }
      expect(await made.probe()).toMatchObject({ state: "unknown" });
      expect(connections()).toBe(0);
    });
  }
});

describe("a LAN name still reaches the game, at the pinned address (X1)", () => {
  // game.lan.test exists only in the test resolver, so a client that asked
  // the system resolver again could not connect at all.
  const PINNED = "game.lan.test";
  let tcp: Server;
  let http: ReturnType<typeof createHttpServer>;
  let udp: ReturnType<typeof realCreateSocket>;
  const reached = { tcp: 0, http: 0, udp: 0 };
  let tcpPort = 0;
  let httpPort = 0;
  let udpPort = 0;

  beforeAll(async () => {
    answers.set(PINNED, ["127.0.0.1"]);
    tcp = createServer((socket) => {
      reached.tcp += 1;
      socket.destroy();
    });
    http = createHttpServer((_request, response) => {
      reached.http += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end("[]");
    });
    udp = realCreateSocket("udp4");
    udp.on("message", () => {
      reached.udp += 1;
    });
    await Promise.all([
      new Promise<void>((done) => tcp.listen(0, "127.0.0.1", () => done())),
      new Promise<void>((done) => http.listen(0, "127.0.0.1", () => done())),
      new Promise<void>((done) => udp.bind(0, "127.0.0.1", () => done())),
    ]);
    tcpPort = (tcp.address() as AddressInfo).port;
    httpPort = (http.address() as AddressInfo).port;
    udpPort = udp.address().port;
  });

  afterAll(async () => {
    answers.delete(PINNED);
    await Promise.all([
      new Promise<void>((done) => tcp.close(() => done())),
      new Promise<void>((done) => http.close(() => done())),
      new Promise<void>((done) => udp.close(() => done())),
    ]);
  });

  /** The port of the listener a client reaches, and how often it was. */
  const listener = (kind: "tcp" | "udp" | "http") => {
    if (kind === "tcp") return { port: tcpPort, count: () => reached.tcp };
    if (kind === "udp") return { port: udpPort, count: () => reached.udp };
    return { port: httpPort, count: () => reached.http };
  };

  it.each([
    ["Source RCON", "tcp"],
    ["7 Days to Die telnet", "tcp"],
    ["Rust WebRCON", "tcp"],
    ["A2S", "udp"],
    ["Palworld REST", "http"],
    ["Docker proxy", "http"],
  ] as const)("%s", async (name, kind) => {
    const client = CLIENTS.find((entry) => entry.name === name);
    if (client === undefined) throw new Error(`no client ${name}`);
    const { port, count } = listener(kind);
    const before = count();
    await client.make(PINNED, port).probe();
    expect(asked).toContain(PINNED);
    expect(count()).toBeGreaterThan(before);
  });
});
