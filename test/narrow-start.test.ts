// The start page on a phone, laid out by a real browser. The page is the real
// one; the bridge is a made-up one, so no engine is needed.
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch, type Browser, type Page } from "./helpers/browser.ts";

const NETWORK = "made:demo.network.json";

function fakeBridge(): Plugin {
  const answers: Record<string, unknown> = {
    "/api/workspace": {
      roots: [{ id: "made", label: "made up", dir: "/made", exists: true }],
      engineRoot: "/made",
      engine: { path: "none", text: "none", commit: null },
    },
    "/api/schema": { network: {}, neuron: {}, from: { network: "made", neuron: "made" } },
    "/api/tree": {
      path: "made:",
      entries: [{ name: "demo.network.json", path: NETWORK, kind: "network", size: 2 }],
    },
    "/api/job-list": { roots: [] },
    "/api/file": { path: NETWORK, root: "made", rel: "demo.network.json", text: "{}\n", mtime: 1, size: 3, kind: "network" },
    "/api/check": { ok: true, errors: [], warnings: [] },
    "/api/describe": { isError: false, body: { ok: false } },
    "/api/pieces": { pieces: [] },
  };
  return {
    name: "made-up-bridge",
    configureServer(server) {
      server.middlewares.use((req, res, nextHandler) => {
        const url = (req.url ?? "").split("?")[0]!;
        if (!url.startsWith("/api/")) return nextHandler();
        res.statusCode = url in answers ? 200 : 404;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(answers[url] ?? { error: "not made up" }));
      });
    },
  };
}

let dir: string;
let server: ViteDevServer;
let browser: Browser;
let base: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "studio-narrow-"));
  server = await createServer({
    configFile: false,
    root: path.resolve(import.meta.dirname, ".."),
    cacheDir: path.join(dir, "vite"),
    logLevel: "error",
    plugins: [fakeBridge()],
    server: { hmr: false, watch: null },
  });
  await new Promise<void>((done) => server.httpServer!.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}/`;
  browser = await launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function visit(width: number, height: number, query = ""): Promise<Page> {
  const page = await browser.open(base + query, width, height);
  await page.until(`document.querySelector("#view-design")?.innerText.trim().length > 0 && !document.querySelector("#state").textContent.includes("connecting")`);
  await page.evaluate("document.fonts.ready.then(() => true)");
  return page;
}

const shown = (selector: string) => `(() => {
  const el = document.querySelector("${selector}");
  return el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().height > 0;
})()`;

const bodyText = "document.body.innerText";
const designText = `document.querySelector("#view-design").innerText`;

async function expectNetworkLayout(page: Page, height: number): Promise<void> {
  await page.until(`document.querySelector("#filepath").textContent.startsWith("${NETWORK}")`);
  await page.until(shown("#stage"), 5_000);
  const stage = await page.evaluate<number>(`document.querySelector("#stage").getBoundingClientRect().height`);
  expect(Math.abs(stage - height * 0.52)).toBeLessThan(2);
  expect(await page.evaluate(shown("#timeline"))).toBe(true);
  expect(await page.evaluate(shown("#play"))).toBe(true);
}

describe.each([
  { width: 390, height: 844 },
  { width: 860, height: 900 },
])("the start page at $width px", ({ width, height }) => {
  let page: Page;
  beforeAll(async () => {
    page = await visit(width, height);
  }, 30_000);
  afterAll(async () => {
    await page?.close();
  });

  it("does not send the reader to the left, where no list is", async () => {
    expect(await page.evaluate(bodyText)).not.toMatch(/on the left/i);
    expect(await page.evaluate(designText)).toMatch(/pick/i);
  });

  it("has no empty stage", async () => {
    expect(await page.evaluate(shown("#stage"))).toBe(false);
  });

  it("has no player with nothing to play", async () => {
    expect(await page.evaluate(shown("#timeline"))).toBe(false);
    expect(await page.evaluate(shown("#play"))).toBe(false);
  });

  it("shows every tab whole, with no sideways scrolling", async () => {
    const cut = await page.evaluate<string[]>(`[...document.querySelectorAll("#tabs [data-tab]")]
      .filter((tab) => {
        const r = tab.getBoundingClientRect();
        return !tab.checkVisibility() || r.width === 0 || r.left < 0 || r.right > innerWidth + 0.5 || tab.scrollWidth > tab.clientWidth + 1;
      })
      .map((tab) => tab.dataset.tab)`);
    expect(cut).toEqual([]);
    expect(await page.evaluate("document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth")).toBe(true);
  });
});

describe("a narrow screen with a network open", () => {
  it("keeps the stage and the player when the address names the network", async () => {
    const page = await visit(390, 844, `?open=${encodeURIComponent(NETWORK)}`);
    await expectNetworkLayout(page, 844);
    await page.close();
  }, 30_000);

  it("brings them back when a network is picked from the start page", async () => {
    const page = await visit(390, 844);
    const row = `[...document.querySelectorAll("#roots button")].find((b) => b.textContent.includes("demo.network.json"))`;
    await page.until(`Boolean(${row})`);
    await page.evaluate(`${row}.click()`);
    await expectNetworkLayout(page, 844);
    await page.close();
  }, 30_000);
});

describe("a wide screen with no network open", () => {
  it("is as it was: the list is on the left, and the stage and player are there", async () => {
    const page = await visit(1280, 800);
    expect(await page.evaluate(designText)).toMatch(/pick a file on the left/i);
    expect(await page.evaluate(`document.querySelector("#state").innerText`)).toMatch(/pick a network on the left/i);
    expect(await page.evaluate(shown("#stage"))).toBe(true);
    expect(await page.evaluate(shown("#timeline"))).toBe(true);
    await page.close();
  }, 30_000);
});
