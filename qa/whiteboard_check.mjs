/**
 * Self-hosted Excalidraw whiteboard P0 browser check.
 *
 * Uses the throwaway demo workspace from qa/whiteboard_check.py. Verifies:
 * - Excalidraw loads with local assets only (no esm.sh/CDN requests);
 * - adding a PingCode work item creates a grouped vector card and autosaves;
 * - selecting the card enables the work-item detail button / NodeInspector;
 * - the Scrum column template persists;
 * - a second writer triggers the optimistic conflict banner and reload latest.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const WORKSPACE = path.resolve(ROOT, "..");
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(WORKSPACE, "node_modules", "playwright-core"));
const BASE = process.env.TB_BASE;
const EDGE = process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const SHOTS = path.join(ROOT, "docs", "screenshots");
if (!BASE) throw new Error("TB_BASE is required");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, label, timeout = 30000, interval = 150) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) return;
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function cookiePair(response) {
  const rows = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie")];
  const raw = rows.find(Boolean);
  if (!raw) throw new Error("missing Set-Cookie");
  return raw.split(";")[0];
}

async function main() {
  const MOCK = process.env.TB_MOCK;
  if (!MOCK) throw new Error("TB_MOCK is required");
  // Read a valid settings shape from the demo workspace, then configure a real
  // PAT mock workspace so work items have absolute PingCode html_url values.
  const demoLogin = await fetch(`${BASE}/api/session/demo`, { method: "POST" });
  assert.equal(demoLogin.status, 200, "demo login for settings");
  const demoCookie = cookiePair(demoLogin);
  await demoLogin.json();
  const demoCatalog = await fetch(`${BASE}/api/catalog`, {
    headers: { Cookie: demoCookie, Accept: "application/json" },
  }).then((response) => response.json());
  assert.ok(demoCatalog.settings, "demo settings available");

  const login = await fetch(`${BASE}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "pc-test-token", base_url: MOCK }),
  });
  assert.equal(login.status, 200, "real mock PAT login");
  const cookie = cookiePair(login);
  const csrf = (await login.json()).csrf_token;

  async function api(pathname, { method = "GET", body } = {}) {
    const headers = { Cookie: cookie, Accept: "application/json" };
    if (method !== "GET") headers["X-CSRF-Token"] = csrf;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${BASE}/api${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} /api${pathname} -> ${response.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }
  const realCatalog = await api("/catalog");
  assert.ok(realCatalog.projects.length >= 3, "mock catalog loaded");
  const savedSettings = await api("/settings", { method: "PUT", body: demoCatalog.settings });
  assert.equal(savedSettings.workspace.has_settings, true);
  const syncResult = await api("/sync", { method: "POST" });
  assert.ok(syncResult.items > 0, "real mock workspace synced");

  const browser = await chromium.launch({ headless: true, executablePath: EDGE });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const [name, value] = [cookie.slice(0, cookie.indexOf("=")), cookie.slice(cookie.indexOf("=") + 1)];
  await context.addCookies([{ name, value, url: BASE }]);
  const page = await context.newPage();
  const problems = [];
  const requests = [];
  const external = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().includes("Permissions policy violation: unload is not allowed") &&
      !message.text().includes("Failed to load resource: the server responded with a status of 409 (Conflict)")
    ) {
      problems.push(`console.error: ${message.text()}`);
    }
  });
  page.on("requestfailed", (request) => {
    problems.push(`requestfailed: ${request.url()} ${request.failure()?.errorText || ""}`);
  });
  page.on("request", (request) => {
    const url = request.url();
    requests.push(url);
    if (!url.startsWith(BASE) && !url.startsWith("data:") && !url.startsWith("blob:")) external.push(url);
  });

  try {
    await page.goto(`${BASE}/whiteboard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="whiteboard-page"]', { timeout: 20000 });
    await page.waitForSelector(".excalidraw", { timeout: 30000 });
    await waitFor(
      async () => (await page.locator('[data-testid^="whiteboard-add-"]').count()) > 0,
      "PingCode card sidebar items",
    );
    await waitFor(
      async () => !(await page.locator('[data-testid^="whiteboard-add-"]').first().isDisabled()),
      "first add-card button enabled",
    );
    assert.equal(await page.locator('[data-testid="whiteboard-conflict-banner"]').count(), 0);
    assert.ok((await page.locator('[data-testid="whiteboard-item-NOVA-101"]').count()) >= 1, "demo work items listed");

    const firstAdd = page.locator('[data-testid^="whiteboard-add-"]').first();
    const addTestId = await firstAdd.getAttribute("data-testid");
    const firstKey = addTestId.replace("whiteboard-add-", "");
    await firstAdd.click();

    await waitFor(
      async () => {
        const board = (await api("/whiteboard")).board;
        return Boolean(
          board &&
            board.version >= 1 &&
            board.scene.elements.some(
              (element) => element?.customData?.traceboard?.kind === "traceboard-workitem" &&
                element?.customData?.traceboard?.key === firstKey,
            ),
        );
      },
      "first card autosaved to SQLite",
    );
    const firstBoard = (await api("/whiteboard")).board;
    const cardElements = firstBoard.scene.elements.filter(
      (element) => element?.customData?.traceboard?.kind === "traceboard-workitem" &&
        element?.customData?.traceboard?.key === firstKey,
    );
    assert.ok(cardElements.length >= 4, "card is a group of vector + text elements");
    assert.ok(
      cardElements.some((element) => element.type === "text" && String(element.text || "").includes(firstKey)),
      "card renders its PingCode key",
    );
    assert.ok(
      cardElements.some((element) => element.type === "text" && String(element.text || "").includes("负责人：")),
      "card renders its assignee",
    );
    const requirementTexts = cardElements
      .filter((element) => element.type === "text")
      .map((element) => String(element.text || ""));
    assert.ok(requirementTexts.some((text) => text.includes("特性 3 项 · 特性预估合计 48h")), "requirement card shows feature count and estimate total");
    for (const [featureKey, owner, hours] of [
      ["NOVA-201", "周予安", "16h"],
      ["NOVA-202", "周予安", "20h"],
      ["NOVA-203", "林知夏", "12h"],
    ]) {
      assert.ok(
        requirementTexts.some((text) => text.includes(featureKey) && text.includes(owner) && text.includes(hours)),
        `requirement card lists feature ${featureKey}, owner and estimate`,
      );
    }
    await waitFor(
      async () => (await page.locator('[data-testid="whiteboard-save-state"]').innerText()).includes("已保存"),
      "saved indicator",
    );
    await page.waitForSelector('[data-testid="whiteboard-selected-card"]', { timeout: 5000 });
    assert.ok((await page.locator('[data-testid="whiteboard-selected-card"]').innerText()).includes(firstKey));
    const sourceBoard = await api("/board?view=quarter");
    const flattenNodes = (nodes, into = []) => {
      for (const node of nodes || []) {
        into.push(node);
        flattenNodes(node.children, into);
      }
      return into;
    };
    const sourceItems = [
      ...flattenNodes(sourceBoard.requirements),
      ...flattenNodes(sourceBoard.orphan_features),
      ...flattenNodes(sourceBoard.unlinked_stories),
    ];
    const firstSourceItem = sourceItems.find((item) => item.key === firstKey);
    assert.ok(
      firstSourceItem?.html_url?.startsWith("https://open.pingcode.com/"),
      `mock item has PingCode URL: ${JSON.stringify({ firstKey, found: firstSourceItem && { key: firstSourceItem.key, html_url: firstSourceItem.html_url }, count: sourceItems.length })}`,
    );
    const cardBackground = cardElements.find((element) => element.type === "rectangle" && Number(element.width) > 100);
    assert.ok(cardBackground, "card has a background rectangle");
    assert.equal(cardBackground.link, firstSourceItem.html_url, "card element carries its PingCode link");
    assert.equal(cardBackground.customData.traceboard.htmlUrl, firstSourceItem.html_url);
    const pingcodeAnchor = page.locator('[data-testid="whiteboard-open-pingcode"]');
    await waitFor(async () => (await pingcodeAnchor.count()) > 0, "PingCode link in selected-card panel");
    assert.equal(await pingcodeAnchor.getAttribute("href"), firstSourceItem.html_url);
    await context.route("https://open.pingcode.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>pingcode stub</body></html>" }),
    );
    const linkPill = firstBoard.scene.elements.find(
      (element) => element?.customData?.traceboardLink?.url === firstSourceItem.html_url,
    );
    assert.ok(linkPill, "card has an inline PingCode link area");
    const canvasBox = await page.locator(".excalidraw__canvas.interactive").boundingBox();
    assert.ok(canvasBox, "Excalidraw interactive canvas visible");
    const savedApp = firstBoard.scene.appState || {};
    const zoom = Number(savedApp.zoom ?? 1);
    const scrollX = Number(savedApp.scrollX ?? 0);
    const scrollY = Number(savedApp.scrollY ?? 0);
    const clickX = canvasBox.x + (Number(linkPill.x) + scrollX + Number(linkPill.width) / 2) * zoom;
    const clickY = canvasBox.y + (Number(linkPill.y) + scrollY + Number(linkPill.height) / 2) * zoom;
    const popupPromise = context.waitForEvent("page", { timeout: 6000 });
    await page.mouse.click(clickX, clickY);
    const popup = await popupPromise;
    await popup
      .waitForURL(/^https:\/\/open\.pingcode\.com\//, { timeout: 6000 })
      .catch(() => undefined);
    await popup.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => undefined);
    assert.ok(popup.url().startsWith(firstSourceItem.html_url), `card link area opens PingCode: ${popup.url()}`);
    await popup.close();
    await page.locator('[data-testid="whiteboard-card-details"]').click();
    await page.waitForSelector('[data-testid="node-inspector"]', { timeout: 5000 });
    assert.ok((await page.locator('[data-testid="node-inspector"]').innerText()).includes(firstKey));
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="node-inspector"]').waitFor({ state: "detached", timeout: 5000 });

    // A user story card must show its subtasks, their estimates/owners and the
    // aggregate story vs subtask hours.
    await page.fill('[data-testid="whiteboard-search"]', "ATLAS-302");
    const storyAdd = page.locator('[data-testid="whiteboard-add-ATLAS-302"]');
    await waitFor(async () => !(await storyAdd.isDisabled()), "story add button enabled", 8000);
    await storyAdd.click();
    await waitFor(
      async () => {
        const board = (await api("/whiteboard")).board;
        return Boolean(
          board &&
            board.scene.elements.some(
              (element) => element?.customData?.traceboard?.kind === "traceboard-workitem" &&
                element?.customData?.traceboard?.key === "ATLAS-302",
            ),
        );
      },
      "story card autosaved to SQLite",
    );
    const afterStory = (await api("/whiteboard")).board;
    const storyTexts = afterStory.scene.elements
      .filter(
        (element) => element?.customData?.traceboard?.kind === "traceboard-workitem" &&
          element?.customData?.traceboard?.key === "ATLAS-302" &&
          element.type === "text",
      )
      .map((element) => String(element.text || ""));
    assert.ok(storyTexts.includes("负责人：苏晴"), "story card shows its owner");
    assert.ok(storyTexts.some((text) => text.includes("工时：故事 12h · 子任务合计 12h")), "story card shows aggregate hours");
    for (const [taskKey, hours] of [["ATLAS-401", "6h"], ["ATLAS-402", "4h"], ["ATLAS-403", "2h"]]) {
      assert.ok(
        storyTexts.some((text) => text.includes(taskKey) && text.includes("苏晴") && text.includes(hours)),
        `story card lists subtask ${taskKey} with owner and estimate`,
      );
    }
    await page.fill('[data-testid="whiteboard-search"]', "");
    assert.ok(afterStory.version > firstBoard.version);

    await page.locator('[data-testid="whiteboard-template-button"]').click();
    await waitFor(
      async () => {
        const board = (await api("/whiteboard")).board;
        const columns = board.scene.elements
          .map((element) => element?.customData?.traceboard)
          .filter((data) => data?.kind === "traceboard-column")
          .map((data) => data.name);
        return ["待办", "进行中", "评审中", "已完成"].every((title) => columns.includes(title));
      },
      "Scrum column template autosaved",
    );
    const afterTemplate = (await api("/whiteboard")).board;
    assert.ok(afterTemplate.version > afterStory.version);
    await waitFor(
      async () => (await page.locator('[data-testid="whiteboard-save-state"]').innerText()).includes("已保存"),
      "saved after template",
    );
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, "35-whiteboard.png") });

    // Simulate another user saving the same board while this tab still holds
    // the previous version, then let this tab try to autosave via a new card.
    const externalTitle = "Scrum 规划白板 · 另一用户刚保存";
    const externalSave = await api("/whiteboard", {
      method: "PUT",
      body: { title: externalTitle, scene: afterTemplate.scene, base_version: afterTemplate.version },
    });
    assert.ok(externalSave.board.version > afterTemplate.version);

    const secondKey = "NOVA-102";
    const secondAdd = page.locator(`[data-testid="whiteboard-add-${secondKey}"]`);
    await waitFor(async () => !(await secondAdd.isDisabled()), "NOVA-102 add button enabled", 8000);
    await secondAdd.click();
    await page.waitForSelector('[data-testid="whiteboard-conflict-banner"]', { timeout: 15000 });
    assert.ok((await page.locator('[data-testid="whiteboard-conflict-banner"]').innerText()).includes("白板已被其他用户更新"));
    assert.ok((await page.locator('[data-testid="whiteboard-save-state"]').innerText()).includes("存在保存冲突"));
    await page.screenshot({ path: path.join(SHOTS, "36-whiteboard-conflict.png") });

    await page.locator('[data-testid="whiteboard-conflict-reload"]').click();
    await waitFor(
      async () => (await page.locator('[data-testid="whiteboard-conflict-banner"]').count()) === 0,
      "conflict reloaded",
    );
    await waitFor(
      async () => (await page.locator('[data-testid="whiteboard-title-input"]').inputValue()) === externalTitle,
      "latest title after conflict reload",
    );
    await waitFor(
      async () => (await page.locator('[data-testid="whiteboard-save-state"]').innerText()).includes("已保存"),
      "saved after conflict reload",
    );
    const secondButton = page.locator(`[data-testid="whiteboard-add-${secondKey}"]`);
    assert.equal(await secondButton.isDisabled(), false, "discarded local card is no longer marked as added");

    // Reload a fresh browser page and confirm the shared saved scene and card
    // binding survive.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".excalidraw", { timeout: 30000 });
    await waitFor(
      async () => (await page.locator('[data-testid^="whiteboard-add-"]').count()) > 0,
      "sidebar after page reload",
    );
    const finalBoard = (await api("/whiteboard")).board;
    assert.equal(finalBoard.version, externalSave.board.version);
    assert.equal(finalBoard.title, externalTitle);
    assert.ok(
      (await page.locator(`[data-testid="whiteboard-add-${firstKey}"]`).innerText()).includes("再添加"),
      "persisted duplicate-capable button after page reload",
    );
    assert.ok(
      (await page.locator('[data-testid="whiteboard-add-ATLAS-302"]').innerText()).includes("再添加"),
      "persisted story button after page reload",
    );

    assert.deepEqual(external, [], `external requests are not allowed: ${external.join(", ")}`);
    const localAssetRequests = requests.filter((url) => url.includes("/excalidraw-assets/"));
    const bootstrapRequests = requests.filter((url) => url.endsWith("/excalidraw-asset-path.js"));
    assert.ok(bootstrapRequests.length > 0, "Excalidraw asset-path bootstrap script loaded from self");
    const localFontProbe = await page.evaluate(async () => {
      const response = await fetch("/excalidraw-assets/fonts/Cascadia/CascadiaCode-Regular.woff2");
      return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
    });
    assert.equal(localFontProbe.status, 200);
    assert.ok(localFontProbe.bytes > 0);
    assert.ok(localAssetRequests.every((url) => url.startsWith(BASE)));
    assert.deepEqual(problems, []);

    console.log(
      "WHITEBOARD_CHECK_OK",
      JSON.stringify({
        first_card: firstKey,
        card_elements: cardElements.length,
        final_version: finalBoard.version,
        self_hosted_font_probe_bytes: localFontProbe.bytes,
        local_asset_requests: localAssetRequests.length,
        external_requests: external.length,
        conflict_reload: true,
      }),
    );
  } finally {
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
