// The target environment check (AppSec finding G1.7).
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkEnvText,
  main,
  parseEnvNames,
  readDokployEnv,
  SELF_TEST,
  selfTest,
} from "./check-target-env.mjs";

const fixture = (name) =>
  fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
// A value that must never reach any output.
const SECRET = "Sup3r-Secret-Value-For-Test-0nly";
const ID = "-cMPJhRMwT7vxF8fl_sxV";
const DOKPLOY = {
  DOKPLOY_URL: "https://dokploy.example.test/",
  DOKPLOY_API_KEY: "synthetic-api-key",
  CF_ACCESS_CLIENT_ID: "synthetic-id",
  CF_ACCESS_CLIENT_SECRET: "synthetic-secret",
};

function io() {
  const out = { stdout: "", stderr: "" };
  return {
    out,
    all: () => out.stdout + out.stderr,
    stdout: { write: (text) => (out.stdout += text) },
    stderr: { write: (text) => (out.stderr += text) },
  };
}

/** A fake fetch that answers application.one with the given env. */
function dokploy(envText, options = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    if (options.status !== undefined) {
      return new Response(`boom ${SECRET}`, { status: options.status });
    }
    const body =
      options.raw ??
      JSON.stringify({ applicationId: options.id ?? ID, env: envText });
    return new Response(body, { status: 200 });
  };
  return { fetchImpl, calls };
}

describe("parseEnvNames", () => {
  it("keeps names and the DEMO_SEED boolean only", () => {
    const parsed = parseEnvNames(
      `# comment\n\nA=1\nexport B = two\nDEMO_SEED="TRUE"\nC='multi\nline'\nD=\n`,
    );
    expect(parsed).toEqual({
      names: ["A", "B", "C", "D", "DEMO_SEED"],
      demoSeedTrue: true,
    });
    expect(JSON.stringify(parsed)).not.toContain("two");
  });

  it("DEMO_SEED other than true is not flagged", () => {
    expect(parseEnvNames("DEMO_SEED=false\n").demoSeedTrue).toBe(false);
    expect(parseEnvNames("DEMO_SEED=\n").demoSeedTrue).toBe(false);
  });

  it("fails closed on empty or malformed text, without the value", () => {
    expect(() => parseEnvNames("")).toThrow(/empty or missing/);
    expect(() => parseEnvNames(undefined)).toThrow(/empty or missing/);
    expect(() => parseEnvNames("# only a comment\n")).toThrow(/no variable/);
    expect(() => parseEnvNames(`A=1\n${SECRET}\n`)).toThrow(
      /^line 2 is not NAME=VALUE$/,
    );
    expect(() => parseEnvNames(`A="${SECRET}\n`)).toThrow(
      /^line 1 opens a quote that never closes$/,
    );
  });
});

describe("checkEnvText", () => {
  it("production refuses every Development-only setting", () => {
    const text = `DEV_SEED_OWNER_EMAIL=a\nDEV_SEED_OWNER_PASSWORD=${SECRET}\nDIALWARDEN_LICENCE=x\nDEMO_SEED=true\nLOG_LEVEL=info\n`;
    expect(checkEnvText(text, "production")).toEqual({
      ok: false,
      offending: [
        "DEV_SEED_OWNER_EMAIL",
        "DEV_SEED_OWNER_PASSWORD",
        "DIALWARDEN_LICENCE",
        "DEMO_SEED=true",
      ],
      count: 5,
    });
  });

  it("stage and development refuse DEMO_SEED=true, allow a licence (9 Dec)", () => {
    const text = "DEMO_SEED=false\nDIALWARDEN_LICENCE=x\nLOG_LEVEL=info\n";
    for (const scope of ["stage", "development"]) {
      expect(checkEnvText(text, scope).ok, scope).toBe(true);
      expect(
        checkEnvText(`${text}DEV_SEED_OWNER_PASSWORD=y\n`, scope),
      ).toMatchObject({ ok: false, offending: ["DEV_SEED_OWNER_PASSWORD"] });
      expect(
        checkEnvText("DEMO_SEED=TRUE\nDIALWARDEN_LICENCE=x\n", scope),
      ).toMatchObject({ ok: false, offending: ["DEMO_SEED=true"] });
    }
  });

  it("hands values to the masker without keeping them", () => {
    const seen = [];
    checkEnvText(`A=${SECRET}\n`, "stage", (value) => seen.push(value));
    expect(seen).toEqual([SECRET]);
  });
});

describe("fixture mode", () => {
  it("a dirty fixture fails with a clear error naming the variable", async () => {
    const sink = io();
    expect(
      await main(
        ["--scope", "production", "--fixture", fixture("dirty-seed-owner.env")],
        sink,
      ),
    ).toBe(1);
    expect(sink.out.stdout).toMatch(
      /::error::G1\.7: .* carries DEV_SEED_OWNER_PASSWORD, a setting that must not be on production/,
    );
    expect(sink.all()).not.toContain("synthetic-fixture-value");
  });

  it("the old development fixture fails on Stage for the seed owner and the demo", async () => {
    const sink = io();
    expect(
      await main(
        ["--scope", "stage", "--fixture", fixture("dirty-development.env")],
        sink,
      ),
    ).toBe(1);
    expect(sink.out.stderr).toMatch(
      /DEV_SEED_OWNER_EMAIL, DEV_SEED_OWNER_PASSWORD, DEMO_SEED=true\n$/,
    );
    expect(sink.all()).not.toMatch(/DIALWARDEN_LICENCE/);
  });

  it("demo servers fail Stage and Development, never the licence", async () => {
    for (const scope of ["stage", "development"]) {
      const sink = io();
      expect(
        await main(
          ["--scope", scope, "--fixture", fixture("dirty-demo-seed.env")],
          sink,
        ),
      ).toBe(1);
      expect(sink.out.stdout).toContain(
        `carries DEMO_SEED=true, a setting that must not be on ${scope}`,
      );
      expect(sink.out.stderr).toMatch(/refused for \w+: DEMO_SEED=true\n$/);
      expect(sink.all()).not.toContain("synthetic-fixture-value");
    }
  });

  it("clean fixtures pass", async () => {
    for (const [scope, file] of [
      ["production", "clean-production.env"],
      ["stage", "clean-stage.env"],
      ["development", "clean-stage.env"],
    ]) {
      const sink = io();
      expect(
        await main(["--scope", scope, "--fixture", fixture(file)], sink),
      ).toBe(0);
      expect(sink.out.stdout).toMatch(/no refused setting/);
    }
  });

  it("the self-test passes on the committed fixtures", async () => {
    const sink = io();
    expect(await main(["--self-test"], sink)).toBe(0);
    expect(sink.out.stdout).toMatch(/dirty fixtures fail, clean fixtures pass/);
  });

  it("the self-test fails when a fixture result differs from its expectation", () => {
    const sink = io();
    const wrong = [
      ...SELF_TEST,
      { file: "dirty-seed-owner.env", scope: "production", expect: [] },
    ];
    expect(selfTest(sink, wrong)).toBe(1);
    expect(sink.out.stdout).toContain(
      "::error::G1.7 self-test: 1 fixture result(s) differ",
    );
    expect(sink.out.stdout).toMatch(
      /dirty-seed-owner\.env as production: fails on .* \(expected a pass\)/,
    );
  });

  it("refuses bad usage", async () => {
    expect(await main(["--scope", "dev", "--fixture", "x"], io())).toBe(2);
    expect(await main(["--scope", "stage"], io())).toBe(2);
    expect(
      await main(
        ["--scope", "stage", "--fixture", "x", "--application-id", ID],
        io(),
      ),
    ).toBe(2);
  });
});

describe("live mode (fake Dokploy)", () => {
  it("reads application.one with the existing credentials", async () => {
    const { fetchImpl, calls } = dokploy("LOG_LEVEL=info\n");
    expect(await readDokployEnv(ID, DOKPLOY, fetchImpl)).toBe(
      "LOG_LEVEL=info\n",
    );
    expect(calls[0].url).toBe(
      `https://dokploy.example.test/api/application.one?applicationId=${ID}`,
    );
    expect(calls[0].headers["x-api-key"]).toBe("synthetic-api-key");
  });

  it("a dirty target fails, never printing a value, and masks values in Actions", async () => {
    const { fetchImpl } = dokploy(
      `DEV_SEED_OWNER_PASSWORD=${SECRET}\nLOG_LEVEL=info\n`,
    );
    const sink = io();
    const code = await main(
      ["--scope", "stage", "--application-id", ID],
      sink,
      { ...DOKPLOY, GITHUB_ACTIONS: "true" },
      fetchImpl,
    );
    expect(code).toBe(1);
    expect(sink.out.stdout).toContain("carries DEV_SEED_OWNER_PASSWORD");
    // The only place the value appears is the mask command the runner consumes.
    const lines = sink
      .all()
      .split("\n")
      .filter((line) => line.includes(SECRET));
    expect(lines).toEqual([`::add-mask::${SECRET}`]);
  });

  it("outside Actions nothing carries a value", async () => {
    const { fetchImpl } = dokploy(`DEV_SEED_OWNER_PASSWORD=${SECRET}\n`);
    const sink = io();
    await main(
      ["--scope", "production", "--application-id", ID],
      sink,
      DOKPLOY,
      fetchImpl,
    );
    expect(sink.all()).not.toContain(SECRET);
  });

  it("a clean target passes", async () => {
    const { fetchImpl } = dokploy(
      "DEMO_SEED=false\nDIALWARDEN_LICENCE=x\nLOG_LEVEL=info\n",
    );
    const sink = io();
    expect(
      await main(
        ["--scope", "stage", "--application-id", ID],
        sink,
        DOKPLOY,
        fetchImpl,
      ),
    ).toBe(0);
  });

  it.each([
    ["an HTTP error", { status: 403 }, /HTTP 403/],
    ["an answer that is not JSON", { raw: `not json ${SECRET}` }, /not JSON/],
    [
      "an answer for another application",
      { id: "another-app-id" },
      /not this application/,
    ],
    [
      "no env field",
      { raw: JSON.stringify({ applicationId: ID, env: null }) },
      /has no env/,
    ],
    ["an empty env", {}, /empty or missing/],
  ])("fails closed on %s", async (_label, options, message) => {
    const { fetchImpl } = dokploy("", options);
    const sink = io();
    expect(
      await main(
        ["--scope", "production", "--application-id", ID],
        sink,
        DOKPLOY,
        fetchImpl,
      ),
    ).toBe(1);
    expect(sink.out.stdout).toMatch(message);
    expect(sink.out.stdout).toMatch(/was not checked, so this run stops/);
    expect(sink.all()).not.toContain(SECRET);
  });

  it("shows only its own message for an unexpected error, never the value", async () => {
    // new URL() throws a TypeError that carries the DOKPLOY_URL value.
    const marker = "unparseable-dokploy-url-Zq7Xk9-marker";
    const sink = io();
    const code = await main(
      ["--scope", "production", "--application-id", ID],
      sink,
      { ...DOKPLOY, DOKPLOY_URL: marker },
      dokploy("A=1").fetchImpl,
    );
    expect(code).not.toBe(0);
    expect(sink.out.stdout).toContain("the environment could not be read");
    expect(sink.out.stderr).toContain("the environment could not be read");
    expect(sink.all()).not.toContain(marker);
  });

  it("fails closed without credentials", async () => {
    const sink = io();
    const env = { ...DOKPLOY, DOKPLOY_API_KEY: "" };
    expect(
      await main(
        ["--scope", "stage", "--application-id", ID],
        sink,
        env,
        dokploy("A=1").fetchImpl,
      ),
    ).toBe(1);
    expect(sink.out.stdout).toMatch(/DOKPLOY_API_KEY is missing/);
  });

  it("retries a server error, then fails closed", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response("", { status: 502 });
    };
    await expect(readDokployEnv(ID, DOKPLOY, fetchImpl)).rejects.toThrow(
      /HTTP 502/,
    );
    expect(calls).toBe(3);
  }, 20_000);
});
