// Chrome's form hints on the pages with password fields (re-walk F5 on
// Development 3183f7e): "Input elements should have autocomplete
// attributes", "Multiple forms should be contained in their own form
// elements", "Password forms should have (optionally hidden) username
// fields", and the Issues panel's "form field without id or name". They come
// from Chrome's autofill, which the default headless shell does not run, so
// this walk uses the full Chromium build. It adds an ARK server (several
// secrets in one file) and removes it again, leaving the instance as found.
/* eslint-disable security/detect-non-literal-fs-filename -- the CI job's fixture game folder */
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ channel: "chromium" });
test.describe.configure({ mode: "serial" });

const SERVER_DIR = process.env.E2E_SERVER_DIR ?? "";
const ARK_DIR = join(dirname(SERVER_DIR), "ark-console-hints");
const ARK = { id: "ark-console-hints", name: "ARK console hints" };
// Playwright runs from apps/web.
const FIXTURES = join(process.cwd(), "../../packs/ark-sa/fixtures");

const OWNER = {
  email: "owner@example.net",
  password: "correct horse battery staple",
};

const PAGES = [
  "/servers/palworld-home/settings",
  "/servers/palworld-home/hooks",
  "/servers/palworld-home/launch",
  `/servers/${ARK.id}/settings`,
  `/servers/${ARK.id}/hooks`,
  `/servers/${ARK.id}/launch`,
  "/settings/profile",
  "/servers/new",
];

/** Chrome's DOM hints and form issues while the page is open. */
async function watchHints(page: Page): Promise<string[]> {
  const hints: string[] = [];
  page.on("console", (message) => {
    if (message.text().startsWith("[DOM]")) {
      hints.push(message.text().replace(/ \(More info.*$/, ""));
    }
  });
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Audits.issueAdded", (event) => {
    const details = event.issue.details.genericIssueDetails;
    if (details?.errorType?.startsWith("Form") === true) {
      hints.push(`issue ${details.errorType}`);
    }
  });
  await cdp.send("Audits.enable");
  return hints;
}

test("the password pages raise no Chrome form hint", async ({ page }) => {
  test.setTimeout(240_000);
  const hints = await watchHints(page);
  await page.goto("/login");
  await page.getByLabel("E-mail address").fill(OWNER.email);
  await page.getByLabel("Password", { exact: true }).fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/");

  const session = (await (
    await page.request.get("/api/v1/auth/session")
  ).json()) as { csrfToken: string };
  const headers = { "x-csrf-token": session.csrfToken };
  if (!existsSync(ARK_DIR)) {
    const config = join(ARK_DIR, "ShooterGame/Saved/Config/WindowsServer");
    mkdirSync(config, { recursive: true });
    for (const name of ["GameUserSettings.ini", "Game.ini"]) {
      cpSync(join(FIXTURES, name), join(config, name));
    }
    cpSync(
      join(FIXTURES, "dialwarden-args.txt"),
      join(ARK_DIR, "dialwarden-args.txt"),
    );
  }
  const added = await page.request.post("/api/v1/servers", {
    headers,
    data: {
      name: ARK.name,
      id: ARK.id,
      packId: "ark-sa",
      os: "linux",
      connector: { kind: "local", root: ARK_DIR },
    },
  });
  expect(added.status()).toBe(201);

  try {
    const found: string[] = [];
    for (const path of PAGES) {
      hints.length = 0;
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      if (path === "/servers/new") {
        await page.getByRole("radio", { name: /SFTP/ }).click();
        await page
          .getByRole("switch", { name: "Panel SFTP with a password" })
          .click();
        await expect(page.getByLabel("Panel password")).toBeVisible();
      }
      // Chrome runs its form checks shortly after the page settles.
      await page.waitForTimeout(1_500);
      found.push(...hints.map((hint) => `${path}: ${hint}`));
    }
    expect(found).toEqual([]);
  } finally {
    const removed = await page.request.delete(`/api/v1/servers/${ARK.id}`, {
      headers,
    });
    expect(removed.ok()).toBeTruthy();
  }
});
