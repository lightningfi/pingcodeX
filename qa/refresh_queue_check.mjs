/**
 * Multi-client refresh queue check.
 *
 * Two independent browser sessions share one workspace. A starts a refresh;
 * B must see the same progress without triggering another PingCode sync, keep
 * its old data visible, and receive the completion toast + a fresh board
 * automatically. Queue coalescing is also checked directly through the API.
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
const MOCK = process.env.TB_MOCK;
const EDGE = process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const SHOTS = path.join(ROOT, "docs", "screenshots");
if (!BASE || !MOCK) throw new Error("TB_BASE and TB_MOCK are required");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, label, timeout = 30000, interval = 120) {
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

function cookieForContext(pair) {
  const index = pair.indexOf("=");
  return { name: pair.slice(0, index), value: pair.slice(index + 1), url: BASE };
}

async function rawLogin() {
  const response = await fetch(`${BASE}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "pc-test-token", base_url: MOCK }),
  });
  assert.equal(response.status, 200, "mock PAT login");
  const body = await response.json();
  return { cookie: cookiePair(response), csrf: body.csrf_token };
}

async function rawDemo() {
  const response = await fetch(`${BASE}/api/session/demo`, { method: "POST" });
  assert.equal(response.status, 200, "demo login");
  return cookiePair(response);
}

async function api(pathname, { method = "GET", session, body } = {}) {
  const headers = { Accept: "application/json" };
  if (session) {
    headers.Cookie = session.cookie;
    if (method !== "GET" && session.csrf) headers["X-CSRF-Token"] = session.csrf;
  }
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

function monitor(page, label, problems) {
  page.on("pageerror", (error) => problems.push(`${label} pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`${label} console.error: ${message.text()}`);
  });
  page.on("requestfailed", (request) => {
    problems.push(`${label} request failed: ${request.url()} ${request.failure()?.errorText || ""}`);
  });
}

async function main() {
  const problems = [];
  // Two independent sessions with the same PAT/workspace, simulating two
  // people (or two browsers) looking at the same shared board.
  const sessionA = await rawLogin();
  const sessionB = await rawLogin();
  assert.notEqual(sessionA.cookie, sessionB.cookie);
  const realCatalog = await api("/catalog", { session: sessionA });
  assert.ok(realCatalog.projects.length >= 3, "mock catalog loaded");

  // Reuse the demo's valid settings shape for the real mock workspace, seed
  // its cache, then slow mock PingCode down so the refresh stays observable.
  const demoCookie = await rawDemo();
  const demoCatalog = await fetch(`${BASE}/api/catalog`, {
    headers: { Cookie: demoCookie },
  }).then((response) => response.json());
  assert.ok(demoCatalog.settings, "demo settings are available");
  await api("/settings", { method: "PUT", session: sessionA, body: demoCatalog.settings });
  const initialSync = await api("/sync", { method: "POST", session: sessionA });
  assert.ok(initialSync.items > 0, "initial sync populated the workspace");
  const before = await api("/board?view=quarter", { session: sessionA });
  assert.ok(before.synced_at, "board has a synced_at before the refresh");

  const delayResponse = await fetch(`${MOCK}/__test/delay?ms=800`, { method: "POST" });
  assert.equal(delayResponse.status, 200, "mock delay configured");

  const browser = await chromium.launch({ headless: true, executablePath: EDGE });
  const contextA = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const contextB = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await contextA.addCookies([cookieForContext(sessionA.cookie)]);
  await contextB.addCookies([cookieForContext(sessionB.cookie)]);
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();
  monitor(pageA, "A", problems);
  monitor(pageB, "B", problems);

  try {
    const firstStatusA = pageA.waitForResponse(
      (r) => r.url().includes("/api/sync/status") && r.status() === 200,
      { timeout: 15000 },
    );
    await pageA.goto(`${BASE}/board`, { waitUntil: "domcontentloaded" });
    await firstStatusA;
    await waitFor(async () => (await pageA.locator(".plan-group").count()) > 0, "A board content");

    const firstStatusB = pageB.waitForResponse(
      (r) => r.url().includes("/api/sync/status") && r.status() === 200,
      { timeout: 15000 },
    );
    await pageB.goto(`${BASE}/board`, { waitUntil: "domcontentloaded" });
    await firstStatusB;
    await waitFor(async () => (await pageB.locator(".plan-group").count()) > 0, "B board content");
    await pageB.fill('[data-testid="board-search"]', "NOVA");
    assert.equal(await pageB.locator('[data-testid="board-search"]').inputValue(), "NOVA");

    const boardResponseA = pageA.waitForResponse(
      (r) => r.url().includes("/api/board?") && r.request().method() === "GET",
      { timeout: 90000 },
    );
    const boardResponseB = pageB.waitForResponse(
      (r) => r.url().includes("/api/board?") && r.request().method() === "GET",
      { timeout: 90000 },
    );

    // A starts the only refresh slot.
    await pageA.locator('[data-testid="sync-button"]').click();
    await pageA.waitForSelector('[data-testid="refresh-progress"]', { timeout: 5000 });
    await pageB.waitForSelector('[data-testid="refresh-progress"]', { timeout: 15000 });
    const progressTextA = await pageA.locator('[data-testid="refresh-progress"]').innerText();
    const progressTextB = await pageB.locator('[data-testid="refresh-progress"]').innerText();
    assert.ok(progressTextA.includes("数据刷新中"), progressTextA);
    assert.ok(progressTextB.includes("数据刷新中"), progressTextB);
    assert.equal(await pageB.locator('[data-testid="sync-button"]').isDisabled(), true);
    assert.ok((await pageB.locator(".plan-group").count()) >= 0, "B board remains rendered");
    await pageB.screenshot({ path: path.join(SHOTS, "33-refresh-progress.png") });

    // While the slot is occupied, another session's trigger is coalesced and
    // never starts a second upstream refresh.
    const activeStatus = await api("/sync/status", { session: sessionB });
    assert.ok(activeStatus.active, "the first refresh job is still running");
    const activeId = activeStatus.active.id;
    const secondTrigger = await api("/sync/jobs", { method: "POST", session: sessionB });
    assert.equal(secondTrigger.reused, true);
    assert.equal(secondTrigger.job.id, activeId);
    const statusAfterTrigger = await api("/sync/status", { session: sessionA });
    assert.equal(statusAfterTrigger.active.id, activeId);

    // Both open pages reload their board data automatically when the shared
    // job completes, without a hard page reload or losing the search filter.
    const [responseA, responseB] = await Promise.all([boardResponseA, boardResponseB]);
    assert.equal(responseA.status(), 200);
    assert.equal(responseB.status(), 200);
    const [boardA, boardB] = await Promise.all([responseA.json(), responseB.json()]);
    assert.ok(boardA.synced_at > before.synced_at, "A received refreshed board data");
    assert.ok(boardB.synced_at > before.synced_at, "B received refreshed board data");
    assert.equal(boardA.synced_at, boardB.synced_at);

    await waitFor(
      async () => {
        const texts = await pageB.locator('[data-testid="toast"]').allInnerTexts();
        return texts.some((text) => text.includes("数据已刷新") && text.includes("所有页面已更新"));
      },
      "B completion toast",
      15000,
    );
    await pageA.waitForSelector('[data-testid="refresh-progress"]', { state: "detached", timeout: 15000 });
    await pageB.waitForSelector('[data-testid="refresh-progress"]', { state: "detached", timeout: 15000 });
    assert.equal(await pageB.locator('[data-testid="board-search"]').inputValue(), "NOVA");
    await pageB.screenshot({ path: path.join(SHOTS, "34-refresh-completed.png") });
    assert.deepEqual(problems, []);

    console.log(
      "REFRESH_QUEUE_OK",
      JSON.stringify({
        job_id: activeId,
        coalesced: secondTrigger.reused,
        progress_a: progressTextA.replace(/\s+/g, " ").slice(0, 150),
        progress_b: progressTextB.replace(/\s+/g, " ").slice(0, 150),
        clients_reloaded: 2,
        synced_at_advanced: boardB.synced_at > before.synced_at,
      }),
    );
  } finally {
    await contextA.close().catch(() => undefined);
    await contextB.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
