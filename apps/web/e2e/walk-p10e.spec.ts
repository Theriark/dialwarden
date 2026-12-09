// The P10-E walk fixes (Test Engineer, 8 Dec), against the server built
// from source, with the changed screens at 1440, 768 and 390 in light and
// dark, saved as CI artifacts (p10e-SCREEN-WIDTH-THEME.jpg). It runs after
// the P10-A walk, with the owner, the admin of the P8 walk and the Palworld
// servers on Paid, and leaves the instance as it found it: the server it
// adds to delete is gone again.
//  - F1, F2: every fleet card's name has room at 768 and keeps its title;
//  - F3: /servers/<slug> opens Settings; an unknown slug says so;
//  - F4: the owner deletes a server from the Danger zone of its Settings
//    page;
//  - F5: the admin opens Raw files; F11: the admin's Add server page
//    never asks for the instance key;
//  - F7: a malformed licence key is refused in words;
//  - F10: the server tabs all show at 390.
/* eslint-disable security/detect-non-literal-fs-filename -- the CI job's fixture game folder and shots folder */
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const SHOTS = "e2e-shots";
const WIDTHS = [1440, 768, 390] as const;
const THEMES = ["light", "dark"] as const;
const SERVER = "palworld-home";
const SERVER_DIR = process.env.E2E_SERVER_DIR ?? "";
const DOOMED_DIR = join(dirname(SERVER_DIR), "palworld-p10e-delete");
const DOOMED = { id: "p10e-delete-check", name: "P10-E delete check" };

const OWNER = {
  email: "owner@example.net",
  password: "correct horse battery staple",
};
const ADMIN = {
  email: "admin@example.net",
  password: "admin passphrase for the walk",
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
        path: `${SHOTS}/p10e-${name}-${width}-${theme}.jpg`,
        type: "jpeg",
        quality: 75,
        fullPage: full,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

test("the owner's fleet, server tabs, delete and licence fixes", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, OWNER);

  // F1, F2: at 768 each card's name has room for words, not one letter
  // per line, and carries the full name as its title.
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto("/");
  const names = page.locator("article h2");
  await expect(names.first()).toBeVisible();
  for (const name of await names.all()) {
    const box = await name.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(120);
    expect(await name.getAttribute("title")).toBe(
      (await name.textContent())?.trim(),
    );
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await shootHere(page, "fleet");

  // F3: the server address alone opens Settings; an unknown one says so.
  await page.goto(`/servers/${SERVER}`);
  await expect(page).toHaveURL(`/servers/${SERVER}/settings`);
  await expect(
    page.getByRole("heading", { name: "Palworld Home settings" }),
  ).toBeVisible();
  await page.goto("/servers/no-such-server");
  await expect(
    page.getByText("This server is not in your fleet"),
  ).toBeVisible();

  // F10: every tab is on screen at 390, wrapped rather than cut.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/servers/${SERVER}/settings`);
  const tabs = page.getByRole("navigation", { name: "Server sections" });
  for (const label of ["Settings", "Raw files", "History", "Hooks", "Launch"]) {
    const box = await tabs.getByRole("link", { name: label }).boundingBox();
    expect(box).not.toBeNull();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await shootHere(page, "server-settings-tabs", false);

  // F4: a server added for the walk is deleted from its Settings page.
  if (!existsSync(DOOMED_DIR)) {
    cpSync(SERVER_DIR, DOOMED_DIR, { recursive: true });
  }
  const csrf = await csrfOf(page);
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
  await page.goto(`/servers/${DOOMED.id}/settings`);
  // The Danger zone at the end of the page, outlined, below the settings.
  const zone = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Danger zone" }) });
  const remove = zone.getByRole("button", { name: "Delete server" });
  await remove.scrollIntoViewIfNeeded();
  await expect(remove).toBeVisible();
  const header = page.locator("header").filter({
    has: page.getByRole("heading", { name: `${DOOMED.name} settings` }),
  });
  await expect(
    header.getByRole("button", { name: "Delete server" }),
  ).toHaveCount(0);
  // The whole page: a viewport shot at each width would scroll away.
  await shootHere(page, "danger-zone");
  await remove.scrollIntoViewIfNeeded();
  await remove.click();
  const confirm = page.getByRole("alertdialog", {
    name: `Delete ${DOOMED.name}?`,
  });
  await expect(
    confirm.getByText(/The game server and its files stay as they are/),
  ).toBeVisible();
  await shootHere(page, "delete-server", false);
  await confirm.getByRole("button", { name: "Delete server" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByText("Server deleted").first()).toBeVisible();
  const gone = await page.request.get(`/api/v1/servers/${DOOMED.id}`);
  expect(gone.status()).toBe(404);
  // The folder on the game host is untouched.
  expect(existsSync(DOOMED_DIR)).toBe(true);

  // F7: a malformed key is refused in words, not with its code.
  await page.goto("/settings/licence");
  await page.getByLabel("Key").fill("not-a-licence-key");
  await page.getByRole("button", { name: "Use this key" }).click();
  await expect(
    page.getByText(/This is not a Dialwarden licence key/),
  ).toBeVisible();
  await expect(page.getByText(/\((format|length|prefix)\)/)).toHaveCount(0);
  await shootHere(page, "licence-malformed", false);
  // Nothing changed: the Paid licence still holds.
  const health = (await (await page.request.get("/healthz")).json()) as {
    plan: string;
  };
  expect(health.plan).toBe("paid");
});

test("the admin opens Raw files and the Add server page asks for no key", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const keyAsks: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/connectors/ssh-key")) {
      keyAsks.push(request.url());
    }
  });
  await signIn(page, ADMIN);

  // F11: the Add server page says owner only and asks for nothing.
  await page.goto("/servers/new");
  await expect(page.getByText("Owner only")).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(keyAsks).toEqual([]);

  // F5: Raw files is a tab for the admin, and the file opens.
  await page.goto(`/servers/${SERVER}/settings`);
  const tabs = page.getByRole("navigation", { name: "Server sections" });
  await tabs.getByRole("link", { name: "Raw files" }).click();
  await expect(page).toHaveURL(`/servers/${SERVER}/raw`);
  await expect(page.locator(".monaco-editor")).toBeVisible();
  await expect(page.getByText("Owner and admins only")).toHaveCount(0);
  await shootHere(page, "raw-admin", false);
});
