// The web fixes of the Gate 2 Development check (Test Engineer, 9 Dec),
// against the server built from source, with the changed screens at 1440,
// 768 and 390 in light and dark, saved as CI artifacts
// (g2-SCREEN-WIDTH-THEME.jpg). It runs after the P10-E walk, with the owner,
// the viewer of the P8 walk and the Palworld servers on Paid, and leaves
// the instance as it found it: the licence key goes back in, and the
// schedule and the server it adds are removed again.
//  - N1: the tab says Sign in after a sign-out;
//  - N2, N2b, N4: no 402, 401 or 404 the page itself caused;
//  - N7: no "by outside the app" in the history;
//  - N13: the hooks status names the probe;
//  - N15: a planned revert is on the calendar;
//  - N17: the Matrix shows the pack's option labels;
//  - N22: a viewer's Plan page says which servers are read only for them.
/* eslint-disable security/detect-non-literal-fs-filename -- the CI job's fixture game folder and shots folder */
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page, type Response } from "@playwright/test";

const SHOTS = "e2e-shots";
const WIDTHS = [1440, 768, 390] as const;
const THEMES = ["light", "dark"] as const;
const SERVER = "palworld-home";
const SERVER_DIR = process.env.E2E_SERVER_DIR ?? "";
const PAID_LICENCE = process.env.E2E_PAID_LICENCE ?? "";
const DOOMED_DIR = join(dirname(SERVER_DIR), "palworld-g2-delete");
const DOOMED = { id: "g2-delete-check", name: "G2 delete check" };

const OWNER = {
  email: "owner@example.net",
  password: "correct horse battery staple",
};
const VIEWER = {
  email: "viewer@example.net",
  password: "viewer passphrase for the walk",
};

test.describe.configure({ mode: "serial" });

async function signIn(
  page: Page,
  account: { email: string; password: string },
): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("E-mail address").fill(account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/");
}

async function csrfOf(page: Page): Promise<string> {
  const session = (await (
    await page.request.get("/api/v1/auth/session")
  ).json()) as { csrfToken: string };
  return session.csrfToken;
}

/** Every API answer of 400 or more the page itself asked for. */
function watchFailures(page: Page): string[] {
  const failed: string[] = [];
  page.on("response", (response: Response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith("/api/") && response.status() >= 400) {
      failed.push(`${response.status()} ${url.pathname}${url.search}`);
    }
  });
  return failed;
}

/** Shoots the page as it stands at every width and theme. */
async function shootHere(page: Page, name: string, full = true) {
  mkdirSync(SHOTS, { recursive: true });
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of WIDTHS) {
      await page.setViewportSize({
        width,
        height: width === 390 ? 844 : 900,
      });
      await page.screenshot({
        path: `${SHOTS}/g2-${name}-${width}-${theme}.jpg`,
        type: "jpeg",
        quality: 75,
        fullPage: full,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

test("the owner's screens and the requests behind them", async ({ page }) => {
  test.setTimeout(400_000);
  const failed = watchFailures(page);
  await signIn(page, OWNER);

  // N7: outside edits (the P10-A walk made some) carry no "by outside".
  await page.goto(`/servers/${SERVER}/history`);
  await expect(
    page.getByText("Edited outside Dialwarden").first(),
  ).toBeVisible();
  await expect(page.getByText("by outside the app")).toHaveCount(0);
  await shootHere(page, "history", false);

  // N13: the status card names the probe, never "Answered by".
  await page.goto(`/servers/${SERVER}/hooks`);
  await expect(page.getByText("Probe", { exact: true })).toBeVisible();
  await expect(page.getByText(/Answered by/i)).toHaveCount(0);
  await shootHere(page, "hooks-status", false);

  // N17: the Matrix words Palworld's Death penalty as the editor does.
  await page.goto("/matrix");
  const table = page.getByRole("table", { name: /settings by server/ });
  await expect(table).toBeVisible();
  await expect(table.getByText("Drop items").first()).toBeVisible();
  await shootHere(page, "matrix", false);

  // N15: a once-schedule's planned revert is on the calendar before the
  // run. Both fall on today, in the month the calendar opens on.
  const csrf = await csrfOf(page);
  const runAt = new Date(Date.now() + 60 * 60 * 1000);
  runAt.setUTCSeconds(0, 0);
  const revertAt = new Date(runAt.getTime() + 30 * 60 * 1000);
  const made = await page.request.post("/api/v1/schedules", {
    headers: { "x-csrf-token": csrf },
    data: {
      server: SERVER,
      name: "G2 planned revert",
      edits: [{ settingKey: "ExpRate", value: 2 }],
      runHooks: "none",
      timezone: "Europe/Lisbon",
      runAt: runAt.toISOString(),
      revertAt: revertAt.toISOString(),
    },
  });
  expect(made.status()).toBe(201);
  const schedule = (await made.json()) as { id: string };
  await page.goto("/schedules");
  await expect(page.getByText("G2 planned revert").first()).toBeVisible();
  await expect(
    page.locator('[title^="G2 planned revert: Revert planned"]').first(),
  ).toBeAttached();
  await shootHere(page, "schedules-planned-revert", false);
  const removed = await page.request.delete(
    `/api/v1/schedules/${schedule.id}`,
    { headers: { "x-csrf-token": csrf } },
  );
  expect(removed.ok()).toBeTruthy();

  // N4: a deleted server's pages ask it for nothing afterwards.
  if (!existsSync(DOOMED_DIR)) {
    cpSync(SERVER_DIR, DOOMED_DIR, { recursive: true });
  }
  const added = await page.request.post("/api/v1/servers", {
    headers: { "x-csrf-token": csrf },
    data: {
      name: DOOMED.name,
      id: DOOMED.id,
      packId: "palworld",
      os: "linux",
      connector: { kind: "local", root: DOOMED_DIR },
    },
  });
  expect(added.status()).toBe(201);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: DOOMED.name })).toBeVisible();
  await page.goto(`/servers/${DOOMED.id}/settings`);
  const zone = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Danger zone" }) });
  await zone.getByRole("button", { name: "Delete server" }).click();
  await page
    .getByRole("alertdialog", { name: `Delete ${DOOMED.name}?` })
    .getByRole("button", { name: "Delete server" })
    .click();
  await expect(page).toHaveURL("/");
  await expect(page.getByText("Server deleted").first()).toBeVisible();
  await page.waitForLoadState("networkidle");

  // N2: on Free the bell never asks for the notifications. The key goes
  // out, two screens load, and the key goes back in.
  await page.goto("/settings/licence");
  await page.getByRole("button", { name: "Remove the key" }).click();
  await page
    .getByRole("alertdialog", { name: "Remove the licence key" })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(page.getByText("Licence removed").first()).toBeVisible();
  for (const path of ["/", "/activity"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  await page.goto("/settings/licence");
  await page.getByLabel("Key").fill(PAID_LICENCE);
  await page.getByRole("button", { name: "Use this key" }).click();
  await expect(page.getByText("Paid plan is on").first()).toBeVisible();

  // N1, N2b: the tab says Sign in after a sign-out, and nothing asks for
  // the entitlement once signed out.
  await page.goto("/settings/profile");
  await expect(page).toHaveTitle("Profile · Dialwarden");
  await page.getByRole("button", { name: /^Account menu for/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page).toHaveTitle("Sign in · Dialwarden");
  await page.waitForLoadState("networkidle");

  // None of the failures the walk found came from the page: no 402 from
  // the notifications, no 401 from the entitlement, no 404 of the deleted
  // server. (The removed key's own answers are not 4xx.)
  expect(
    failed.filter(
      (line) =>
        line.includes("/api/v1/notifications") ||
        line.includes("/api/v1/entitlement") ||
        line.includes(`/api/v1/servers/${DOOMED.id}`),
    ),
  ).toEqual([]);
});

test("a viewer's Plan page says which servers are read only for them", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, VIEWER);
  await page.goto("/settings/plan");
  await expect(
    page.getByRole("heading", {
      name: "Every server is editable on this plan",
    }),
  ).toBeVisible();
  await expect(page.getByText("Read only for you").first()).toBeVisible();
  await expect(page.getByText("Editable", { exact: true })).toHaveCount(0);
  await expect(
    page.getByText(/your role and grants decide which of them you edit/),
  ).toBeVisible();
  await shootHere(page, "plan-viewer");
});
