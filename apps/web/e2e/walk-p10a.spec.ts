// The P10-A account walk (references/ui-standard.md): the web side of the
// server's P10-A fixes, against the server built from source, with the
// screens it changed at 1440, 768 and 390 in light and dark, saved as CI
// artifacts (p10a-SCREEN-WIDTH-THEME.jpg). It runs last, after the P10-B2
// walk, with the owner and one Palworld server on Paid, and leaves the
// instance as it found it: the second session ends, the walk's token is
// revoked, the password is unchanged and the server file's admin password
// is put back.
//  - L14: the bell's poll carries X-Dialwarden-Background: 1, nothing the
//    person does carries it;
//  - X4: the own-session list, sign out the others and this device, with
//    the current password;
//  - L23: the token expiry, the no-expiry warning and a day already past;
//  - L18: a common password lands on the new password field;
//  - L9: a restore that puts a secret back says so on the page.
/* eslint-disable security/detect-non-literal-fs-filename -- the CI job's fixture game folder and shots folder */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type Request } from "@playwright/test";

// The restore action names what it puts back (Gate 2 re-walk wording).
const RESTORE_ACTION = /^Restore (this|the version)/;

const SHOTS = "e2e-shots";
const WIDTHS = [1440, 768, 390] as const;
const THEMES = ["light", "dark"] as const;
const SERVER = "palworld-home";
const SERVER_DIR = process.env.E2E_SERVER_DIR ?? "";
const SETTINGS_FILE = join(
  SERVER_DIR,
  "Pal/Saved/Config/LinuxServer/PalWorldSettings.ini",
);
const BACKGROUND = "x-dialwarden-background";
const INBOX = "/api/v1/notifications?limit=50";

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

/**
 * Shoots the page as it stands at every width and theme, without loading
 * it again, so a state a click made (an open dialog, an error, a notice)
 * is in every shot.
 */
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
        path: `${SHOTS}/p10a-${name}-${width}-${theme}.jpg`,
        type: "jpeg",
        quality: 75,
        fullPage: full,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

/** The server file's admin password, set by hand as an outside edit. */
function setAdminPassword(value: string): void {
  const text = readFileSync(SETTINGS_FILE, "utf8");
  const next = text.replace(
    /AdminPassword="[^"]*"/,
    `AdminPassword="${value}"`,
  );
  expect(next).not.toBe(text);
  writeFileSync(SETTINGS_FILE, next);
}

test("the bell polls in the background and the own sessions sign out", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const marked: Request[] = [];
  const unmarked: Request[] = [];
  page.on("request", (request) => {
    if (!new URL(request.url()).pathname.startsWith("/api/")) return;
    const header = new Map(Object.entries(request.headers())).get(BACKGROUND);
    (header === undefined ? unmarked : marked).push(request);
  });
  const firstPoll = page.waitForRequest((request) =>
    request.url().endsWith(INBOX),
  );
  await signIn(page);
  const poll = await firstPoll;
  expect(new Map(Object.entries(poll.headers())).get(BACKGROUND)).toBe("1");

  // A second session of the same account, in a browser of its own.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signIn(otherPage);

  await page.goto("/settings/profile");
  const card = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Sessions" }),
  });
  const list = card.getByRole("list", { name: "Your sessions" });
  // The earlier walks' own sign-ins may still be live (30 minutes idle).
  await expect
    .poll(async () => list.getByRole("listitem").count())
    .toBeGreaterThanOrEqual(2);
  await expect(list.getByText("This device")).toHaveCount(1);
  await expect(list.getByText(/Chrome on Linux/).first()).toBeVisible();
  await shootHere(page, "profile-sessions");

  // Sign out the others: the password is asked, a wrong one is refused.
  await card
    .getByRole("button", { name: "Sign out all other sessions" })
    .click();
  const dialog = page.getByRole("alertdialog", {
    name: "Sign out every other session?",
  });
  await expect(
    dialog.getByRole("button", { name: "Sign out others" }),
  ).toBeDisabled();
  await dialog.getByLabel("Current password").fill("not the password at all");
  await dialog.getByRole("button", { name: "Sign out others" }).click();
  await expect(
    dialog.getByText("The current password is wrong."),
  ).toBeVisible();
  await shootHere(page, "sessions-sign-out-others", false);
  await dialog.getByLabel("Current password").fill(OWNER.password);
  await dialog.getByRole("button", { name: "Sign out others" }).click();
  await expect(
    page.getByText(/^\d+ other sessions? signed out$/).first(),
  ).toBeVisible();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  // The other browser is signed out on the server.
  const ended = await otherPage.request.get("/api/v1/servers");
  expect(ended.status()).toBe(401);
  await other.close();

  // Nothing the person did carried the background header; only the poll.
  expect(marked.length).toBeGreaterThan(0);
  for (const request of marked) {
    expect(request.url()).toContain(INBOX);
    expect(request.method()).toBe("GET");
  }
  expect(
    unmarked.some((request) => request.url().includes("/auth/sessions")),
  ).toBe(true);

  // Sign out this device: back to the sign-in page, signed out for real.
  await card.getByRole("button", { name: "Sign out this device" }).click();
  const own = page.getByRole("alertdialog", { name: "Sign out this device?" });
  await own.getByLabel("Current password").fill(OWNER.password);
  await own.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  const after = await page.request.get("/api/v1/servers");
  expect(after.status()).toBe(401);
});

test("a token expires after 90 days unless chosen otherwise, and no expiry warns", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page);
  await page.goto("/settings/tokens");
  const expiry = page.getByLabel("Expires");
  await expect(expiry).toHaveValue("90");
  await expect(page.getByText(/^Works until /)).toBeVisible();

  // A day already past is the server's 422, said on the date field.
  await page.getByLabel("Name").fill("P10-A walk token");
  await expiry.selectOption("custom");
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const day = [
    yesterday.getFullYear(),
    String(yesterday.getMonth() + 1).padStart(2, "0"),
    String(yesterday.getDate()).padStart(2, "0"),
  ].join("-");
  await page.getByLabel("Expiry date").fill(day);
  await page.getByRole("button", { name: "Create token" }).click();
  await expect(
    page.getByText(
      "The expiry date has already passed. Pick a date in the future.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Expiry date")).toHaveAttribute(
    "aria-invalid",
    "true",
  );

  // Seven days: made, shown once with its expiry, listed with the date.
  await expiry.selectOption("7");
  await page.getByRole("button", { name: "Create token" }).click();
  const reveal = page.getByRole("dialog", { name: "Your new API token" });
  await expect(reveal.getByText(/It expires on /)).toBeVisible();
  await reveal.getByLabel("I have copied it").check();
  await reveal.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("P10-A walk token").first()).toBeVisible();

  // No expiry: the warning shows before anything is made.
  await expiry.selectOption("never");
  await expect(page.getByText("This token never expires")).toBeVisible();
  await shootHere(page, "tokens-expiry");

  // The walk's token goes again.
  const tokens = (await (await page.request.get("/api/v1/tokens")).json()) as {
    items: { id: string; name: string; expiresAt: string | null }[];
  };
  const made = tokens.items.find((item) => item.name === "P10-A walk token");
  expect(made?.expiresAt).not.toBeNull();
  const csrf = await csrfOf(page);
  const revoked = await page.request.delete(
    `/api/v1/tokens/${made?.id ?? ""}`,
    { headers: { "x-csrf-token": csrf } },
  );
  expect(revoked.ok()).toBeTruthy();
});

test("a common new password is refused on its field", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page);
  await page.goto("/settings/profile");
  const card = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Password" }),
  });
  await card.getByLabel("Current password").fill(OWNER.password);
  await card.getByLabel("New password", { exact: true }).fill("password1234");
  await card.getByLabel("New password again").fill("password1234");
  await card.getByRole("button", { name: "Change password" }).click();
  await expect(
    card.getByText(/on a list of common passwords that attackers try first/),
  ).toBeVisible();
  await expect(
    card.getByLabel("New password", { exact: true }),
  ).toHaveAttribute("aria-invalid", "true");
  await card
    .getByLabel("New password", { exact: true })
    .scrollIntoViewIfNeeded();
  await shootHere(page, "password-too-common", false);
  // The old password still signs in: nothing changed.
  const check = await page.request.get("/api/v1/auth/session");
  expect(check.ok()).toBeTruthy();
});

test("a restore that puts a secret back says so on the page", async ({
  page,
}) => {
  test.setTimeout(300_000);
  expect(SERVER_DIR).not.toBe("");
  await signIn(page);
  // Two outside edits of the admin password, each seen by a settings read.
  for (const value of ["e2e-older-secret", "e2e-newer-secret"]) {
    setAdminPassword(value);
    await page.goto(`/servers/${SERVER}/settings`);
    await expect(
      page.getByRole("heading", { name: "Palworld Home settings" }),
    ).toBeVisible();
  }
  await page.goto(`/servers/${SERVER}/history`);
  const outside = page
    .getByRole("listitem")
    .filter({ hasText: "Edited outside Dialwarden" });
  await expect(outside.first()).toBeVisible();
  // The older of the two holds the older secret. On a phone the notice
  // above the timeline is brought into view after the click.
  await page.setViewportSize({ width: 390, height: 844 });
  await outside.nth(1).getByRole("button", { name: RESTORE_ACTION }).click();
  await expect(
    page
      .getByText("This restore put back 1 secret setting to an earlier value.")
      .first(),
  ).toBeVisible();
  await expect(
    page.getByText(/A password or key now holds an older value/),
  ).toBeInViewport();
  expect(readFileSync(SETTINGS_FILE, "utf8")).toContain(
    'AdminPassword="e2e-older-secret"',
  );
  await page.setViewportSize({ width: 1280, height: 720 });
  await shootHere(page, "history-secrets-restored");

  // The file as it was found: an empty admin password.
  setAdminPassword("");
  await page.goto(`/servers/${SERVER}/settings`);
  await expect(
    page.getByRole("heading", { name: "Palworld Home settings" }),
  ).toBeVisible();
});
