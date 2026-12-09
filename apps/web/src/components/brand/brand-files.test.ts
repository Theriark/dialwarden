// The B2 emblem files the page links to (shell review, 9 Dec): every icon
// index.html and the manifest name is in public/, /favicon.ico answers at
// the root with the 16, 32 and 48 px icon, the touch and maskable icons are
// opaque at their sizes, and the old raster logos are gone. The server
// answers whatever public/ holds (web.ts), so a file here is a route there.
/* eslint-disable security/detect-non-literal-fs-filename -- the web app's own public folder */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = join(__dirname, "../../..");
const PUBLIC = join(WEB, "public");
const BRAND = join(PUBLIC, "brand");

const read = (path: string) => readFileSync(join(PUBLIC, path));

/** Width, height and PNG colour type (2 RGB, 6 RGBA) from the IHDR. */
function png(path: string): { width: number; height: number; color: number } {
  const bytes = read(path);
  expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    color: bytes.readUInt8(25),
  };
}

/** The sizes inside an .ico (0 in a directory entry means 256). */
function icoSizes(path: string): number[] {
  const bytes = read(path);
  expect(bytes.readUInt16LE(2)).toBe(1);
  const count = bytes.readUInt16LE(4);
  return Array.from({ length: count }, (_, i) => bytes.readUInt8(6 + i * 16));
}

describe("brand files", () => {
  const html = readFileSync(join(WEB, "index.html"), "utf8");
  const manifest = JSON.parse(read("site.webmanifest").toString("utf8")) as {
    theme_color: string;
    background_color: string;
    icons: { src: string; sizes: string; purpose: string }[];
  };

  it("links the favicon set of the brand's USAGE.md", () => {
    expect(html).toContain(
      '<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48" />',
    );
    expect(html).toMatch(
      /<link\s+rel="icon"\s+href="\/brand\/dw-favicon-tile-32\.svg"\s+type="image\/svg\+xml"\s+\/>/,
    );
    expect(html).toContain(
      '<link rel="apple-touch-icon" href="/brand/apple-touch-icon-180x180.png" />',
    );
    expect(html).toContain('<meta name="theme-color" content="#141B2D" />');
    const hrefs = [...html.matchAll(/(?:href|content)="(\/[^"]+)"/g)].map(
      (match) => match[1] ?? "",
    );
    expect(hrefs.length).toBeGreaterThan(5);
    for (const href of hrefs) {
      expect(existsSync(join(PUBLIC, href)), href).toBe(true);
    }
  });

  it("answers /favicon.ico at the root with the 16, 32 and 48 px icon", () => {
    expect(icoSizes("favicon.ico")).toEqual([16, 32, 48]);
    expect(read("favicon.ico").equals(read("brand/favicon.ico"))).toBe(true);
  });

  it("makes the SVG favicon an opaque tile that ignores the system theme", () => {
    // A tab's colour follows the browser theme, not prefers-color-scheme, so
    // the icon carries its own Midnight tile, as the .ico does (PR 60 F1).
    for (const size of [16, 32]) {
      const svg = read(`brand/dw-favicon-tile-${size}.svg`).toString("utf8");
      expect(svg).not.toMatch(/prefers-color-scheme|@media/);
      // The first shape covers the whole viewBox in Midnight.
      const tile =
        /viewBox="0 0 (\d+) (\d+)"[^>]*><rect width="(\d+)" height="(\d+)" rx="[\d.]+" fill="#141B2D"\/>/.exec(
          svg,
        );
      expect(tile?.slice(1).map(Number)).toEqual([size, size, size, size]);
    }
  });

  it("gives the manifest any and maskable icons at 192 and 512", () => {
    expect(manifest.theme_color).toBe("#141b2d");
    expect(manifest.background_color).toBe("#eef2f7");
    expect(
      manifest.icons.map((icon) => `${icon.purpose} ${icon.sizes}`),
    ).toEqual([
      "any 192x192",
      "any 512x512",
      "maskable 192x192",
      "maskable 512x512",
    ]);
    for (const icon of manifest.icons) {
      const size = Number(icon.sizes.split("x")[0]);
      const file = png(icon.src);
      expect([file.width, file.height]).toEqual([size, size]);
      if (icon.purpose === "maskable") {
        // On Midnight, no transparency for the launcher to crop into.
        expect(file.color, icon.src).toBe(2);
      }
    }
  });

  it("makes the touch icon an opaque 180 px square", () => {
    expect(png("brand/apple-touch-icon-180x180.png")).toEqual({
      width: 180,
      height: 180,
      color: 2,
    });
  });

  it("holds the SVG emblem in light and dark, and no raster logo", () => {
    const names = readdirSync(BRAND);
    for (const base of [
      "dw-lockup-horizontal",
      "dw-lockup-stacked",
      "dw-mark-small",
      "dw-mark",
    ]) {
      expect(names).toContain(`${base}.svg`);
      expect(names).toContain(`${base}-dark.svg`);
    }
    expect(names.filter((name) => /^(logo|app-icon)-/.test(name))).toEqual([]);
  });

  it("lists every brand file in MANIFEST.sha256 with its hash", () => {
    const lines = read("brand/MANIFEST.sha256")
      .toString("utf8")
      .trim()
      .split("\n");
    const listed = new Map(
      lines.map((line) => {
        const [hash = "", name = ""] = line.split(/\s+/);
        return [name, hash];
      }),
    );
    const files = readdirSync(BRAND).filter((n) => n !== "MANIFEST.sha256");
    expect([...listed.keys()].sort()).toEqual(files.sort());
    for (const name of files) {
      const hash = createHash("sha256")
        .update(readFileSync(join(BRAND, name)))
        .digest("hex");
      expect(listed.get(name), name).toBe(hash);
    }
  });
});
