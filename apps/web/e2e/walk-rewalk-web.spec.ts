// The web fixes of the Gate 2 re-walk on Development 3183f7e (Test Engineer,
// 17 Dec), against the server built from source, with the changed screens
// at 1440, 768 and 390 in light and dark, saved as CI artifacts
// (rewalk-SCREEN-WIDTH-THEME.jpg). It adds two Palworld servers of its own
// and a preset, and removes them again, leaving the instance as found.
//  - F1: an edit is never blocked by an invalid value the user did not
//    change; F4: the range message reads "Must be at most 20×.";
//  - F3: the Hooks probe is "Palworld REST API";
//  - F7: the launch snippets run Palworld's own ./PalServer.sh;
//  - F8, F9: the bulk review and result words, every chosen server listed;
//  - F13: the fleet's "Last change" lines name their cause.
/* eslint-disable security/detect-non-literal-fs-filename -- the CI job's fixture game folder and shots folder */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

const SHOTS = "e2e-shots";
const WIDTHS = [1440, 768, 390] as const;
const THEMES = ["light", "dark"] as const;
const SERVER = "palworld-home";
const SERVER_DIR = process.env.E2E_SERVER_DIR ?? "";
const INI = "Pal/Saved/Config/LinuxServer/PalWorldSettings.ini";
// Two servers of this walk's own: one already holds the preset's value.
const HOLDS = { id: "rewalk-holds", name: "Rewalk Lisbon", rate: "3.500000" };
const TAKES = { id: "rewalk-takes", name: "Rewalk Porto", rate: "1.000000" };
const PRESET = "Rewalk rates";

const OWNER = {
  email: "owner@example.net",
  password: "correct horse battery staple",
};

test.describe.configure({ mode: "serial" });

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("E-mail address").fill(OWNER.email);
  await page.getByLabel("Password", { exact: true }).fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/");
}

async function csrfOf(page: Page): Promise<string> {
  const session = (await (
    await page.request.get("/api/v1/auth/session")
  ).json()) as { csrfToken: string };
  return session.csrfToken;
}

/** Shoots the page at every width and theme, with focus (if given)
 *  scrolled to the middle of each viewport. */
async function shootHere(
  page: Page,
  name: string,
  full = false,
  focus?: Locator,
) {
  mkdirSync(SHOTS, { recursive: true });
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of WIDTHS) {
      await page.setViewportSize({
        width,
        height: width === 390 ? 844 : 900,
      });
      await focus?.evaluate((node) => {
        node.scrollIntoView({ block: "center" });
      });
      await page.screenshot({
        path: `${SHOTS}/rewalk-${name}-${width}-${theme}.jpg`,
        type: "jpeg",
        quality: 75,
        fullPage: full,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

/** A copy of the fixture game folder with its own experience rate. */
function gameCopy(id: string, rate: string): string {
  const dir = join(dirname(SERVER_DIR), id);
  if (!existsSync(dir)) {
    cpSync(SERVER_DIR, dir, { recursive: true });
  }
  const ini = join(dir, INI);
  writeFileSync(
    ini,
    readFileSync(ini, "utf8").replace(/ExpRate=[\d.]+/, `ExpRate=${rate}`),
  );
  return dir;
}

test("the re-walk's web fixes, screen by screen", async ({ page }) => {
  test.setTimeout(420_000);
  await signIn(page);
  const csrf = await csrfOf(page);
  const headers = { "x-csrf-token": csrf };

  // F1 and F4: a typed rate over the maximum reads as a sentence and blocks;
  // the stored values never do.
  await page.goto(`/servers/${SERVER}/settings`);
  const rate = page.getByLabel("Experience rate", { exact: true });
  await rate.fill("99");
  await expect(page.getByText("Must be at most 20×.").first()).toBeVisible();
  // The help names the unit and its symbol; a port gets no unit line.
  await expect(
    page.getByText(/Unit: multiplier \(×\)\./).first(),
  ).toBeVisible();
  await expect(page.getByText(/Unit: port\./)).toHaveCount(0);
  await expect(page.getByText(/fix the errors first/)).toBeVisible();
  await shootHere(page, "settings-range", false, rate);
  await page
    .getByRole("button", { name: /Discard|Reset/ })
    .first()
    .click();

  // F3: the probe is named in words.
  await page.goto(`/servers/${SERVER}/hooks`);
  await expect(page.getByText("Palworld REST API").first()).toBeVisible();
  await expect(page.getByText("palworldRest")).toHaveCount(0);
  await shootHere(page, "hooks");

  // F7: the snippets run Palworld's own server script.
  await page.goto(`/servers/${SERVER}/launch`);
  await expect(page.getByLabel("Game executable")).toHaveAttribute(
    "placeholder",
    "./PalServer.sh",
  );
  await expect(page.getByText(/\.\/PalServer\.sh/).first()).toBeVisible();
  await expect(page.getByText(/server_binary/)).toHaveCount(0);
  await shootHere(
    page,
    "launch-snippets",
    false,
    page.getByLabel("Game executable"),
  );

  // F8, F9: a bulk apply to two servers, one already holding the value.
  const added: string[] = [];
  try {
    for (const copy of [HOLDS, TAKES]) {
      const answer = await page.request.post("/api/v1/servers", {
        headers,
        data: {
          name: copy.name,
          id: copy.id,
          packId: "palworld",
          os: "linux",
          connector: { kind: "local", root: gameCopy(copy.id, copy.rate) },
        },
      });
      expect(answer.status()).toBe(201);
      added.push(copy.id);
    }
    const made = await page.request.post("/api/v1/presets", {
      headers,
      data: {
        name: PRESET,
        description: "The rate one of the two already has.",
        packId: "palworld",
        values: { ExpRate: 3.5 },
      },
    });
    expect(made.status()).toBe(201);
    const preset = (await made.json()) as { id: string };

    await page.goto("/presets");
    // "1 value", not "1 values" (Test Engineer on PR 69).
    await expect(
      page.getByText("1 value", { exact: true }).first(),
    ).toBeVisible();
    await shootHere(page, "presets");
    await page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: PRESET }) })
      .last()
      .getByRole("button", { name: "Apply to many servers" })
      .click();
    const dialog = page.getByRole("dialog", {
      name: `Apply ${PRESET} to many servers`,
    });
    await expect(dialog).toBeVisible();
    // Only this walk's two servers.
    for (const box of await dialog.getByRole("checkbox").all()) {
      const name = await box.evaluate(
        (node) => (node as HTMLInputElement).labels?.[0]?.textContent ?? "",
      );
      if ((await box.isChecked()) !== name.includes("Rewalk")) {
        await box.click();
      }
    }
    await dialog
      .getByRole("button", { name: "Next: review the diffs" })
      .click();
    await expect(dialog.getByText("Already holds these values")).toBeVisible();
    await expect(
      dialog.getByText(/1 of 2 servers has a change set ready\./),
    ).toBeVisible();
    await expect(
      dialog.getByText("1 need a restart", { exact: true }),
    ).toHaveCount(0);
    await shootHere(page, "bulk-review");
    await dialog.getByRole("button", { name: "Next: hooks" }).click();
    await dialog.getByRole("button", { name: "Apply to 1 server" }).click();
    await expect(
      dialog.getByText("Every server took the preset"),
    ).toBeVisible();
    const results = dialog.getByRole("table", { name: "Results by server" });
    await expect(results.getByText(HOLDS.name)).toBeVisible();
    await expect(results.getByText(TAKES.name)).toBeVisible();
    await expect(results.getByText("Already holds these values")).toBeVisible();
    await shootHere(page, "bulk-result");
    await dialog.getByRole("button", { name: "Close" }).last().click();

    // F13: the fleet names the cause of each server's last change.
    await page.goto("/");
    await expect(page.getByText(/— preset applied by /).first()).toBeVisible();
    await expect(page.getByText("Palworld · Linux").first()).toBeVisible();
    // The closed dialog's overlay fades out first.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    await shootHere(page, "fleet", true);

    const removed = await page.request.delete(`/api/v1/presets/${preset.id}`, {
      headers,
    });
    expect(removed.ok()).toBeTruthy();
  } finally {
    for (const id of added) {
      await page.request.delete(`/api/v1/servers/${id}`, { headers });
    }
  }
});
