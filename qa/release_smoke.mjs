import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(ROOT, "..", "node_modules", "playwright-core"));
const BASE = process.env.SMOKE_BASE || "http://127.0.0.1:8795";
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const errors = [];
const external = [];

const browser = await chromium.launch({ headless: true, executablePath: EDGE });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (!request.url().startsWith(BASE) && !request.url().startsWith("data:") && !request.url().startsWith("blob:")) {
      external.push(request.url());
    }
  });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="login-page"]');
  await page.click('[data-testid="demo-login"]');
  await page.waitForSelector(".plan-group");
  await page.waitForFunction(() => {
    return (
      !document.querySelector(".board-skeleton") &&
      document.querySelectorAll(".plan-group").length === 6 &&
      document.querySelectorAll(".tree-row").length === 47
    );
  });
  assert.equal(await page.locator(".plan-group").count(), 6);
  assert.equal(await page.locator(".tree-row").count(), 47);
  assert.equal(await page.locator(".source-ticket-chip").count(), 6);
  assert.equal(await page.locator(".metric-grid, .metric-card, .health-strip").count(), 0);
  assert.ok((await page.locator(".tree-row.row-has-error").count()) >= 5);
  assert.ok((await page.locator(".tree-row.row-has-warning").count()) >= 1);
  assert.ok(await page.locator('[data-testid="issue-owner-bar"]').isVisible());
  assert.deepEqual(
    await page.locator(".check-count").allInnerTexts(),
    ["8", "4", "2", "6", "6"],
  );
  assert.ok((await page.locator(".rollup-line").count()) >= 12);
  assert.ok((await page.locator(".topbar").innerText()).includes("追溯检查"));
  assert.ok((await page.locator('[data-testid="check-delivery"]').count()) === 1);
  await page.locator('[data-testid="branch-demo-idea-101"] .plan-group-title').click();
  await page.waitForSelector('[data-testid="node-inspector"]');
  const inspector = await page.locator('[data-testid="node-inspector"]').innerText();
  assert.ok(inspector.includes("来源工单") && inspector.includes("NOVA-T101"));
  await page.keyboard.press("Escape");
  await page.screenshot({ path: path.join(ROOT, "qa", "release-smoke.png") });
  await page.click('[data-testid="nav-team"]');
  await page.waitForSelector('[data-testid="team-quarter-view"]');
  await page.waitForFunction(() => document.querySelectorAll(".team-gate-card").length >= 1);
  assert.equal(await page.locator('[data-testid="team-plan-view-team"]').getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator('[data-testid="team-gate-section"]').count(), 1);
  await page.screenshot({ path: path.join(ROOT, "qa", "release-smoke-team.png") });
  await page.click('[data-testid="team-plan-view-personal"]');
  await page.waitForSelector('[data-testid="team-page"] .team-timeline');
  await page.waitForFunction(() => {
    return (
      document.querySelectorAll(".team-item").length >= 44 &&
      document.querySelectorAll(".team-bar").length >= 42 &&
      document.querySelectorAll(".team-lane").length >= 7
    );
  });
  assert.ok((await page.locator(".team-item.row-has-error").count()) >= 10);
  await page.click('[data-testid="nav-board"]');
  await page.waitForSelector(".plan-group");
  await page.click('[data-testid="view-sprint"]');
  await page.waitForSelector('[data-testid="sprint-load-panel"]');
  await page.waitForFunction(() => {
    return (
      !document.querySelector(".board-skeleton") &&
      Boolean(document.querySelector('[data-testid="period-select"]')?.value?.startsWith("sprint:")) &&
      Boolean(document.querySelector('[data-testid="sprint-load-panel"]')?.textContent?.includes("80h / 人"))
    );
  });
  assert.equal(await page.locator('[data-testid="check-delivery"]').count(), 0);
  await page.screenshot({ path: path.join(ROOT, "qa", "release-smoke-sprint.png") });
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log("RELEASE_SMOKE_OK demo groups=6 rows=47 checks=8/4/2/6/6 ticketChips=6 redRows+ownerBar=true teamViewGate=true personalTimeline=true sprintLoad=80h");
} catch (error) {
  console.error("RELEASE_SMOKE_FAILED", error);
  process.exitCode = 1;
} finally {
  await new Promise((resolve) => setTimeout(resolve, 200));
  process.exit(process.exitCode || 0);
}
