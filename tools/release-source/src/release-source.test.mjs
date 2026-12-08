/* eslint-disable security/detect-non-literal-fs-filename -- temporary files of the test */
// Which digest Release checks: Stage, or for a dry run on an empty Stage the
// Development digest as a stand-in.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  immutableDigest,
  main,
  readDokployImage,
  selectSource,
  SourceError,
  standInNotice,
} from "./release-source.mjs";

const IMAGE = "ghcr.io/theriark/dialwarden";
const STAGE_DIGEST = `sha256:${"a".repeat(64)}`;
const DEV_DIGEST = `sha256:${"b".repeat(64)}`;
const COMMIT = "c".repeat(40);
const STAGE_ID = "-cMPJhRMwT7vxF8fl_sxV";
const DEV_ID = "oOeHOxSOBdf80di9Fu-Bv";
// Credentials that must never reach any output.
const SECRET = "Sup3r-Secret-Value-For-Test-0nly";
const DOKPLOY = {
  DOKPLOY_URL: "https://dokploy.example.test/",
  DOKPLOY_API_KEY: SECRET,
  CF_ACCESS_CLIENT_ID: "synthetic-id",
  CF_ACCESS_CLIENT_SECRET: SECRET,
};
const NOTICE = `Stage is empty; dry run checked the Development digest ${DEV_DIGEST} (commit ${COMMIT}) instead; a real release still requires the Stage digest`;

function io() {
  const out = { stdout: "", stderr: "" };
  return {
    out,
    all: () => out.stdout + out.stderr,
    stdout: { write: (text) => (out.stdout += text) },
    stderr: { write: (text) => (out.stderr += text) },
  };
}

/** A fake Dokploy: application id -> the application.one answer. */
function dokploy(apps, options = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    const id = new URL(url).searchParams.get("applicationId");
    calls.push(id);
    if (options.status !== undefined) {
      return new Response(`boom ${SECRET}`, { status: options.status });
    }
    const app = new Map(Object.entries(apps)).get(id);
    if (app === undefined) {
      return new Response(`not found ${SECRET}`, { status: 404 });
    }
    return new Response(
      options.raw ?? JSON.stringify({ applicationId: id, ...app }),
      { status: 200 },
    );
  };
  return { fetchImpl, calls };
}

const neverReadDev = async () => {
  throw new Error("Development must not be read");
};

describe("selectSource", () => {
  it("dry run, empty Stage, valid Development digest: the stand-in, with the warning text", async () => {
    for (const stageImage of ["", "   ", null, undefined]) {
      const result = await selectSource({
        dryRun: true,
        image: IMAGE,
        stageImage,
        readDevImage: async () => `${IMAGE}@${DEV_DIGEST}`,
      });
      expect(result).toEqual({ standIn: true, digest: DEV_DIGEST });
      expect(standInNotice(result.digest, COMMIT)).toBe(NOTICE);
    }
  });

  it("real run, empty Stage: the error it always gave, and Development is never read", async () => {
    for (const stageImage of ["", null, undefined]) {
      await expect(
        selectSource({
          dryRun: false,
          image: IMAGE,
          stageImage,
          readDevImage: neverReadDev,
        }),
      ).rejects.toThrow(
        `Stage runs '', not an immutable ${IMAGE}@sha256 digest`,
      );
    }
  });

  it("dry run, Stage runs a digest: Stage, no stand-in, Development never read", async () => {
    await expect(
      selectSource({
        dryRun: true,
        image: IMAGE,
        stageImage: `${IMAGE}@${STAGE_DIGEST}`,
        readDevImage: neverReadDev,
      }),
    ).resolves.toEqual({ standIn: false, digest: STAGE_DIGEST });
  });

  it("real run, Stage runs a digest: Stage", async () => {
    await expect(
      selectSource({
        dryRun: false,
        image: IMAGE,
        stageImage: `${IMAGE}@${STAGE_DIGEST}`,
        readDevImage: neverReadDev,
      }),
    ).resolves.toEqual({ standIn: false, digest: STAGE_DIGEST });
  });

  it("Stage runs a non-immutable reference: an error in both modes, no stand-in", async () => {
    for (const stageImage of [
      `${IMAGE}:latest`,
      `${IMAGE}:27.0.0-rc.1`,
      `${IMAGE}@sha256:short`,
      `ghcr.io/someone/else@${STAGE_DIGEST}`,
      `${IMAGE}:latest@${STAGE_DIGEST}`,
    ]) {
      for (const dryRun of [true, false]) {
        await expect(
          selectSource({
            dryRun,
            image: IMAGE,
            stageImage,
            readDevImage: neverReadDev,
          }),
        ).rejects.toThrow(
          `Stage runs '${stageImage}', not an immutable ${IMAGE}@sha256 digest`,
        );
      }
    }
  });

  it("dry run, empty Stage, no Development digest: an error", async () => {
    for (const devImage of ["", null, undefined]) {
      await expect(
        selectSource({
          dryRun: true,
          image: IMAGE,
          stageImage: "",
          readDevImage: async () => devImage,
        }),
      ).rejects.toThrow(/Development runs '' too/);
    }
    await expect(
      selectSource({
        dryRun: true,
        image: IMAGE,
        stageImage: "",
        readDevImage: async () => `${IMAGE}:sha-${COMMIT}`,
      }),
    ).rejects.toThrow(
      `Stage runs '', and the dry run cannot stand in for it: Development runs '${IMAGE}:sha-${COMMIT}', not an immutable ${IMAGE}@sha256 digest`,
    );
  });

  it("refuses a dry_run that is not a boolean", async () => {
    await expect(
      selectSource({
        dryRun: "true",
        image: IMAGE,
        stageImage: "",
        readDevImage: neverReadDev,
      }),
    ).rejects.toBeInstanceOf(SourceError);
  });
});

describe("immutableDigest and standInNotice", () => {
  it("keeps only <image>@sha256:<64 hex>", () => {
    expect(immutableDigest(`${IMAGE}@${STAGE_DIGEST}`, IMAGE, "Stage")).toBe(
      STAGE_DIGEST,
    );
    expect(() =>
      immutableDigest(`${IMAGE}@${STAGE_DIGEST.toUpperCase()}`, IMAGE, "Stage"),
    ).toThrow(SourceError);
  });

  it("refuses a notice without a digest and a full commit", () => {
    expect(() => standInNotice(DEV_DIGEST, "abc")).toThrow(SourceError);
    expect(() => standInNotice("sha256:x", COMMIT)).toThrow(SourceError);
  });
});

describe("readDokployImage", () => {
  it("reads dockerImage, and '' when the application runs none", async () => {
    const { fetchImpl } = dokploy({
      [STAGE_ID]: { dockerImage: null },
      [DEV_ID]: { dockerImage: `${IMAGE}@${DEV_DIGEST}` },
    });
    await expect(readDokployImage(STAGE_ID, DOKPLOY, fetchImpl)).resolves.toBe(
      "",
    );
    await expect(readDokployImage(DEV_ID, DOKPLOY, fetchImpl)).resolves.toBe(
      `${IMAGE}@${DEV_DIGEST}`,
    );
  });

  /** A fake fetch that plays the given answers in order (an Error rejects). */
  function sequence(answers) {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(String(url));
      const answer = answers[calls.length - 1];
      if (answer instanceof Error) {
        throw answer;
      }
      if (typeof answer === "number") {
        return new Response(`boom ${SECRET}`, { status: answer });
      }
      return new Response(
        JSON.stringify({ applicationId: STAGE_ID, dockerImage: answer }),
        { status: 200 },
      );
    };
    return { fetchImpl, calls };
  }
  const noPause = async () => {};

  it("retries a 5xx answer and reads the digest on the third call", async () => {
    const { fetchImpl, calls } = sequence([
      503,
      503,
      `${IMAGE}@${STAGE_DIGEST}`,
    ]);
    await expect(
      readDokployImage(STAGE_ID, DOKPLOY, fetchImpl, noPause),
    ).resolves.toBe(`${IMAGE}@${STAGE_DIGEST}`);
    expect(calls).toHaveLength(3);
  });

  it("gives up after three 5xx answers", async () => {
    const { fetchImpl, calls } = sequence([503, 503, 503, 503]);
    const error = await readDokployImage(
      STAGE_ID,
      DOKPLOY,
      fetchImpl,
      noPause,
    ).catch((caught) => caught);
    expect(error).toBeInstanceOf(SourceError);
    expect(error.message).toBe(
      `the Dokploy read of ${STAGE_ID} failed (HTTP 503)`,
    );
    expect(calls).toHaveLength(3);
  });

  it("retries a network error and reads the digest after it", async () => {
    const { fetchImpl, calls } = sequence([
      new TypeError("fetch failed"),
      `${IMAGE}@${STAGE_DIGEST}`,
    ]);
    await expect(
      readDokployImage(STAGE_ID, DOKPLOY, fetchImpl, noPause),
    ).resolves.toBe(`${IMAGE}@${STAGE_DIGEST}`);
    expect(calls).toHaveLength(2);
  });

  it("fails closed without leaking credentials or the answer", async () => {
    const pause = async () => {};
    const cases = [
      [dokploy({}, { status: 500 }).fetchImpl, /HTTP 500/],
      [dokploy({}, { status: 401 }).fetchImpl, /HTTP 401/],
      [dokploy({ [STAGE_ID]: {} }, { raw: "not json" }).fetchImpl, /not JSON/],
      [
        dokploy({ [STAGE_ID]: {} }, { raw: '{"applicationId":"other"}' })
          .fetchImpl,
        /not application/,
      ],
      [
        dokploy({ [STAGE_ID]: { dockerImage: 42 } }).fetchImpl,
        /no readable dockerImage/,
      ],
    ];
    for (const [fetchImpl, message] of cases) {
      const error = await readDokployImage(
        STAGE_ID,
        DOKPLOY,
        fetchImpl,
        pause,
      ).catch((caught) => caught);
      expect(error).toBeInstanceOf(SourceError);
      expect(error.message).toMatch(message);
      expect(error.message).not.toContain(SECRET);
    }
    await expect(
      readDokployImage(STAGE_ID, { ...DOKPLOY, DOKPLOY_API_KEY: "" }),
    ).rejects.toThrow("DOKPLOY_API_KEY is missing");
  });
});

describe("main", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "release-source-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const select = (dryRun, out) => [
    "select",
    "--dry-run",
    dryRun,
    "--image",
    IMAGE,
    "--stage-application-id",
    STAGE_ID,
    "--dev-application-id",
    DEV_ID,
    "--out",
    out,
  ];

  it("dry run on an empty Stage writes the stand-in and warns", async () => {
    const { fetchImpl, calls } = dokploy({
      [STAGE_ID]: { dockerImage: "" },
      [DEV_ID]: { dockerImage: `${IMAGE}@${DEV_DIGEST}` },
    });
    const out = join(dir, "source.env");
    const stream = io();
    expect(await main(select("true", out), stream, DOKPLOY, fetchImpl)).toBe(0);
    expect(calls).toEqual([STAGE_ID, DEV_ID]);
    expect(readFileSync(out, "utf8")).toBe(
      `stand_in=true\ndigest=${DEV_DIGEST}\n`,
    );
    expect(stream.out.stdout).toMatch(/^::warning::Stage is empty;/);
    expect(stream.all()).not.toContain(SECRET);
  });

  it("real run on an empty Stage fails and never reads Development", async () => {
    const { fetchImpl, calls } = dokploy({
      [STAGE_ID]: {},
      [DEV_ID]: { dockerImage: `${IMAGE}@${DEV_DIGEST}` },
    });
    const stream = io();
    expect(
      await main(select("false", join(dir, "o")), stream, DOKPLOY, fetchImpl),
    ).toBe(1);
    expect(calls).toEqual([STAGE_ID]);
    expect(stream.out.stdout).toBe(
      `::error::Stage runs '', not an immutable ${IMAGE}@sha256 digest\n`,
    );
  });

  it("Stage with a digest is used as it is", async () => {
    const { fetchImpl, calls } = dokploy({
      [STAGE_ID]: { dockerImage: `${IMAGE}@${STAGE_DIGEST}` },
    });
    const out = join(dir, "source.env");
    expect(await main(select("true", out), io(), DOKPLOY, fetchImpl)).toBe(0);
    expect(calls).toEqual([STAGE_ID]);
    expect(readFileSync(out, "utf8")).toBe(
      `stand_in=false\ndigest=${STAGE_DIGEST}\n`,
    );
  });

  it("a Dokploy failure stops the run without the answer body", async () => {
    const stream = io();
    expect(
      await main(
        select("true", join(dir, "o")),
        stream,
        DOKPLOY,
        dokploy({}, { status: 403 }).fetchImpl,
      ),
    ).toBe(1);
    expect(stream.out.stdout).toMatch(/^::error::the Dokploy read/);
    expect(stream.all()).not.toContain(SECRET);
  });

  it("notice prints the warning, and never writes the job summary itself", async () => {
    const summary = join(dir, "summary.md");
    const stream = io();
    expect(
      await main(
        ["notice", "--digest", DEV_DIGEST, "--commit", COMMIT],
        stream,
        { GITHUB_STEP_SUMMARY: summary },
      ),
    ).toBe(0);
    expect(stream.out.stdout).toBe(`::warning::${NOTICE}\n`);
    expect(existsSync(summary)).toBe(false);
  });

  it("notice --callout prints the summary callout with the digest and commit", async () => {
    const stream = io();
    expect(
      await main(
        ["notice", "--digest", DEV_DIGEST, "--commit", COMMIT, "--callout"],
        stream,
        {},
      ),
    ).toBe(0);
    expect(stream.out.stdout).toBe(`> [!WARNING]\n> **${NOTICE}.**\n`);
    expect(stream.out.stdout).not.toContain("::warning::");
  });

  it("usage errors exit 2", async () => {
    expect(await main([], io(), {})).toBe(2);
    expect(await main(["select", "--dry-run", "maybe"], io(), {})).toBe(2);
    expect(await main(["notice", "--digest", DEV_DIGEST], io(), {})).toBe(2);
  });
});
