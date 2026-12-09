// The shell and the B2 emblem (shell review, 9 Dec), against the server
// built from source, with the screens at 1440, 768 and 390 in light and
// dark, saved as CI artifacts (shell-SCREEN-WIDTH-THEME.jpg). It only reads:
// the theme and rail choices it makes live in this browser context.
//  - the icon routes answer: /favicon.ico, the SVG favicon, the touch icon
//    and every manifest icon;
//  - sign-in: the stacked hero in the theme's colours;
//  - the header: the brand cell shares the sidebar's right edge at 1440,
//    the mark alone over the rail, the lockup at 768, and at 390 the mark
//    alone in a 44 px target with the page title only in the page;
//  - a live theme switch shows the other logo file without a reload;
//  - the fleet cards carry their game's glyph;
//  - the favicon at tab size, on a light and a dark tab under either system
//    scheme: Playwright can't capture the browser's own tab strip, so a
//    strip of the tab's size draws the same files.
/* eslint-disable security/detect-non-literal-fs-filename -- one shots folder the CI job owns */
import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";

const SHOTS = "e2e-shots";
const WIDTHS = [1440, 768, 390] as const;
const THEMES = ["light", "dark"] as const;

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

async function sizeTo(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
}

/** Shoots the page as it stands at every width and theme. */
async function shootHere(
  page: Page,
  name: string,
  check?: (width: number, theme: string) => Promise<void>,
) {
  mkdirSync(SHOTS, { recursive: true });
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of WIDTHS) {
      await sizeTo(page, width);
      await check?.(width, theme);
      await page.screenshot({
        path: `${SHOTS}/shell-${name}-${width}-${theme}.jpg`,
        type: "jpeg",
        quality: 80,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

/** The one logo image showing in a place: this file, and loaded. */
async function expectLogo(place: Locator, src: string): Promise<Locator> {
  const shown = place.locator("img[data-theme-logo]:visible");
  await expect(shown).toHaveCount(1);
  await expect(shown).toHaveAttribute("src", src);
  await expect
    .poll(() => shown.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  return shown;
}

/** A box's measure once the layout has settled on it. */
async function expectMeasure(
  measure: () => Promise<number | undefined>,
  expected: number,
): Promise<void> {
  await expect
    .poll(async () => Math.round((await measure()) ?? -1))
    .toBe(expected);
}

test("the icon routes answer with the emblem", async ({ page }) => {
  for (const [path, type] of [
    ["/favicon.ico", "image/x-icon"],
    ["/brand/dw-favicon-tile-32.svg", "image/svg+xml"],
    ["/brand/apple-touch-icon-180x180.png", "image/png"],
    ["/brand/safari-pinned-tab.svg", "image/svg+xml"],
  ] as const) {
    const answer = await page.request.get(path);
    expect(answer.status(), path).toBe(200);
    expect(answer.headers()["content-type"], path).toBe(type);
  }
  const manifest = await page.request.get("/site.webmanifest");
  expect(manifest.status()).toBe(200);
  const { icons } = (await manifest.json()) as {
    icons: { src: string; purpose: string }[];
  };
  expect(icons.map((icon) => icon.purpose).sort()).toEqual([
    "any",
    "any",
    "maskable",
    "maskable",
  ]);
  for (const icon of icons) {
    const answer = await page.request.get(icon.src);
    expect(answer.status(), icon.src).toBe(200);
  }
  // The old raster logos are gone for good.
  expect(
    (await page.request.get("/brand/logo-horizontal-1200x400.png")).status(),
  ).toBe(404);

  await page.goto("/login");
  await expect(
    page.locator('link[rel="icon"][href="/favicon.ico"]'),
  ).toHaveCount(1);
  const svgIcon = page.locator('link[rel="icon"][type="image/svg+xml"]');
  await expect(svgIcon).toHaveCount(1);
  const svgHref = (await svgIcon.getAttribute("href")) ?? "";
  expect(svgHref).toBe("/brand/dw-favicon-tile-32.svg");

  // The tab's colour follows the browser theme, not the system's colour
  // scheme (Incognito, or a dark browser theme on a light system), so both
  // icons must read on a light and a dark tab under either scheme (PR 60
  // F1). Each shot is one system scheme with both tabs; the light-scheme
  // shot's dark tab and the dark-scheme shot's light tab are the
  // mismatched cases.
  const origin = new URL(page.url()).origin;
  const TABS = [
    { name: "light tab", tab: "#ffffff", strip: "#dee1e6", text: "#202124" },
    { name: "dark tab", tab: "#3c3c3c", strip: "#202124", text: "#e8eaed" },
  ];
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of THEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1440, height: 88 });
    const rows = TABS.map(
      (
        t,
      ) => `<div style="display:flex;gap:8px;padding:10px 12px 0;background:${t.strip};color:${t.text}">
        <div style="display:flex;align-items:center;gap:8px;width:260px;height:34px;padding:0 12px;border-radius:8px 8px 0 0;background:${t.tab}">
          <img src="${origin}${svgHref}" width="16" height="16" alt=""><span>Fleet · Dialwarden</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;width:260px;height:34px;padding:0 12px;border-radius:8px 8px 0 0;background:${t.tab}">
          <img src="${origin}/favicon.ico" width="16" height="16" alt=""><span>Sign in · Dialwarden</span>
        </div>
        <span style="align-self:center;margin-left:16px">${t.name} · system scheme ${scheme} · left: the SVG icon, right: /favicon.ico</span>
      </div>`,
    );
    await page.setContent(
      `<!doctype html><html><body style="margin:0;font:12px system-ui,sans-serif">${rows.join("")}</body></html>`,
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.images].every((img) => img.naturalWidth > 0),
        ),
      )
      .toBe(true);
    // The SVG icon is opaque Midnight at its edge under this scheme: it
    // brings its own background instead of relying on the tab's.
    const edge = await page.evaluate(async (src) => {
      const img = new Image(32, 32);
      img.src = src;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 32;
      canvas.height = 32;
      const context = canvas.getContext("2d");
      context?.drawImage(img, 0, 0, 32, 32);
      return [...(context?.getImageData(1, 16, 1, 1).data ?? [])];
    }, `${origin}${svgHref}`);
    expect(edge).toEqual([20, 27, 45, 255]);
    await page.screenshot({
      path: `${SHOTS}/shell-favicon-tab-1440-${scheme}.jpg`,
      type: "jpeg",
      quality: 90,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
});

test("sign-in shows the stacked emblem in the theme's colours", async ({
  page,
}) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  const main = page.getByRole("main");
  await shootHere(page, "signin", async (width, theme) => {
    const shown = await expectLogo(
      main,
      theme === "dark"
        ? "/brand/dw-lockup-stacked-dark.svg"
        : "/brand/dw-lockup-stacked.svg",
    );
    // The mark is 72 of the lockup's 111 units: 72 px, 56 px at 390.
    await expectMeasure(
      async () => (await shown.boundingBox())?.height,
      width === 390 ? 86 : 111,
    );
  });
});

test("the header, the sidebar and the fleet", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page);
  await expect(
    page.getByRole("heading", { name: "Fleet", level: 1 }),
  ).toBeVisible();
  const bar = page.locator("header.sticky");

  // Every card carries its game's glyph.
  const glyphs = page.locator("article svg[data-glyph]");
  await expect(glyphs.first()).toBeVisible();
  expect(await glyphs.count()).toBe(await page.locator("article").count());

  await shootHere(page, "fleet", async (width, theme) => {
    const dark = theme === "dark" ? "-dark" : "";
    if (width === 390) {
      await expectLogo(bar, `/brand/dw-mark-small${dark}.svg`);
      const home = bar.getByRole("link", { name: "Fleet" });
      await expectMeasure(async () => (await home.boundingBox())?.width, 44);
      await expectMeasure(async () => (await home.boundingBox())?.height, 44);
      // The title is the page's own heading, not the bar's too.
      await expect(bar.getByText("Fleet", { exact: true })).toHaveCount(0);
      return;
    }
    const shown = await expectLogo(
      bar,
      `/brand/dw-lockup-horizontal${dark}.svg`,
    );
    await expectMeasure(
      async () => (await shown.boundingBox())?.height,
      width === 768 ? 28 : 32,
    );
    // The brand cell (1440) or the menu cell (768) ends where the sidebar
    // does.
    const cell =
      width === 1440 ? bar.getByRole("link").first() : bar.locator("div.w-16");
    const aside = await page.locator("aside").boundingBox();
    await expectMeasure(
      async () => {
        const box = await cell.boundingBox();
        return (box?.x ?? 0) + (box?.width ?? 0);
      },
      Math.round((aside?.x ?? 0) + (aside?.width ?? 0)),
    );
  });

  // The collapsed rail at 1440: the mark alone, centred over it.
  await sizeTo(page, 1440);
  await page.getByRole("button", { name: "Collapse navigation" }).click();
  mkdirSync(SHOTS, { recursive: true });
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await expectLogo(
      bar,
      `/brand/dw-mark-small${theme === "dark" ? "-dark" : ""}.svg`,
    );
    await expectMeasure(
      async () => (await bar.getByRole("link").first().boundingBox())?.width,
      64,
    );
    await page.screenshot({
      path: `${SHOTS}/shell-rail-1440-${theme}.jpg`,
      type: "jpeg",
      quality: 80,
    });
  }
  await page.getByRole("button", { name: "Expand navigation" }).click();
  await page.emulateMedia({ colorScheme: "light" });

  // A live theme switch shows the other file, without a reload.
  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("menuitemradio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expectLogo(bar, "/brand/dw-lockup-horizontal-dark.svg");
  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("menuitemradio", { name: "Light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expectLogo(bar, "/brand/dw-lockup-horizontal.svg");
});
