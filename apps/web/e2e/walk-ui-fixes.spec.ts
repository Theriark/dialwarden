// The UI fixes of the #45 and #46 docs reviews (references/ui-standard.md),
// against the server built from source, with the changed screens at 1440,
// 768 and 390 in light and dark, saved as CI artifacts
// (uifix-SCREEN-WIDTH-THEME.jpg). It runs last and leaves the instance as
// it found it: the walk's preset is deleted again.
//  - presets: the From server help names what is not saved, a new preset
//    names the panel-managed settings it left out (PR 46 skipped), and an
//    apply with nothing else left says why (422 no_change with skipped);
//  - the add-server wizard: the Local folder example lies outside /data.
/* eslint-disable security/detect-non-literal-fs-filename -- one shots folder the CI job owns */
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const SHOTS = "e2e-shots";
const WIDTHS = [1440, 768, 390] as const;
const THEMES = ["light", "dark"] as const;
const SERVER = "palworld-home";
const PRESET = "UI fixes walk preset";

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
        path: `${SHOTS}/uifix-${name}-${width}-${theme}.jpg`,
        type: "jpeg",
        quality: 75,
        fullPage: full,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

test("a preset leaves the panel's settings out and says so", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page);
  await page.goto("/presets");
  await page.getByRole("button", { name: "Create preset" }).click();
  const create = page.getByRole("alertdialog", { name: "Create a preset" });
  await expect(
    create.getByText(
      /Settings the hosting panel manages \(such as the name, ports and slots\) are not saved\./,
    ),
  ).toBeVisible();
  await create.getByLabel("From server").selectOption(SERVER);
  await expect(create.getByText("Values to save")).toBeVisible();
  // By role: "Name" is also part of setting labels in the values list.
  await create.getByRole("textbox", { name: "Name", exact: true }).fill(PRESET);
  await shootHere(page, "preset-create", false);
  await create.getByRole("button", { name: "Create", exact: true }).click();
  // Every current value of the server, less what the panel manages.
  await expect(page.getByText("Preset created").first()).toBeVisible();
  const left = page.getByText(/^Left out, managed by the panel: /).first();
  await expect(left).toBeVisible();
  await expect(left).toContainText("Server name");
  await shootHere(page, "preset-created-skipped", false);

  // Applied to the server it came from, the answer depends on what the
  // earlier walks left there (a pending change, for one): either a draft
  // whose save dialog names the settings left out, or 422 no_change with
  // skipped when nothing else differs. Both say what the panel manages.
  const card = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: PRESET }) })
    .last();
  await card.getByLabel("Apply to").selectOption(SERVER);
  await card.getByRole("button", { name: "Apply with diff" }).click();
  const review = page.getByRole("dialog", { name: "Save these changes?" });
  const nothingLeft = page
    .getByText(/^Nothing left to apply: the other values already match/)
    .first();
  await expect(review.or(nothingLeft)).toBeVisible();
  if (await review.isVisible()) {
    await expect(
      review.getByText(/^Left out, managed by the panel: /),
    ).toBeVisible();
    await shootHere(page, "preset-apply-skipped", false);
    await review.getByRole("button", { name: "Cancel" }).click();
    await expect(review).toHaveCount(0);
  } else {
    await expect(nothingLeft).toContainText("the panel manages");
    await shootHere(page, "preset-apply-nothing-left", false);
  }

  // The walk's preset goes again.
  const session = (await (
    await page.request.get("/api/v1/auth/session")
  ).json()) as { csrfToken: string };
  const presets = (await (
    await page.request.get("/api/v1/presets")
  ).json()) as {
    items: { id: string; name: string }[];
  };
  const made = presets.items.find((item) => item.name === PRESET);
  expect(made).toBeDefined();
  const removed = await page.request.delete(
    `/api/v1/presets/${made?.id ?? ""}`,
    { headers: { "x-csrf-token": session.csrfToken } },
  );
  expect(removed.ok()).toBeTruthy();
});

test("the add-server wizard suggests a folder outside the data folder", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page);
  await page.goto("/servers/new");
  await page.getByText("Local folder", { exact: true }).click();
  const root = page.getByLabel("Server folder");
  await expect(root).toHaveAttribute("placeholder", "/srv/palworld");
  await expect(
    page.getByText(/outside the data folder of Dialwarden\./),
  ).toBeVisible();
  await shootHere(page, "wizard-local");
});
