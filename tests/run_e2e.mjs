#!/usr/bin/env node
/**
 * Traceboard browser acceptance test.
 *
 * It starts an isolated backend + fake PingCode Open API v2 server on local
 * ports, drives the real production bundle with Microsoft Edge / Chromium, and
 * writes screenshots + an evidence report to ../qa and ../docs/screenshots.
 *
 * Usage (from the project root, after `npm run build` in frontend/):
 *   node tests/run_e2e.mjs
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const WORKSPACE = path.resolve(ROOT, "..");
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(WORKSPACE, "node_modules", "playwright-core"));

const BACKEND_PORT = 8790;
const MOCK_PORT = 8791;
const BASE = `http://127.0.0.1:${BACKEND_PORT}`;
const EDGE =
  process.env.EDGE_PATH ||
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PYTHON =
  process.env.SCRUM_VIEW_PYTHON ||
  (process.platform === "win32"
    ? path.join(ROOT, "backend", ".venv", "Scripts", "python.exe")
    : path.join(ROOT, "backend", ".venv", "bin", "python"));

const SCREENSHOTS = path.join(ROOT, "docs", "screenshots");
const QA_DIR = path.join(ROOT, "qa");
const EXPORT_FILE = path.join(QA_DIR, "traceboard-export-sample.csv");
const REPORT_FILE = path.join(QA_DIR, "e2e-report.json");

fs.mkdirSync(SCREENSHOTS, { recursive: true });
fs.mkdirSync(QA_DIR, { recursive: true });
// Keep the ephemeral SQLite database inside the project: some Windows sandboxes
// deny subprocess writes under %TEMP%, while the workspace is writable.
const TEMP_DIR = fs.mkdtempSync(path.join(QA_DIR, ".e2e-"));

const report = {
  started_at: new Date().toISOString(),
  base_url: BASE,
  browser: EDGE,
  steps: [],
  console_errors: [],
  page_errors: [],
  failed_requests: [],
  external_requests: [],
  screenshots: [],
  counts: {},
  status: "running",
};

let browser = null;
let backend = null;
let mock = null;
let currentStep = "bootstrap";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(message) {
  process.stdout.write(`[e2e] ${message}\n`);
}

async function waitUntil(predicate, label, timeout = 12000, interval = 120) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`,
  );
}

async function httpReady(url, timeout = 30000) {
  await waitUntil(
    async () => {
      try {
        const response = await fetch(url);
        return response.ok;
      } catch {
        return false;
      }
    },
    `HTTP ${url}`,
    timeout,
    200,
  );
}

function monitor(page, label) {
  page.on("console", (message) => {
    if (message.type() === "error") {
      report.console_errors.push({ page: label, text: message.text() });
    }
  });
  page.on("pageerror", (error) => {
    report.page_errors.push({ page: label, text: error.message });
  });
  page.on("requestfailed", (request) => {
    // Aborted requests during navigation are noise; a real failure has an error text.
    if (request.failure()?.errorText) {
      report.failed_requests.push({
        page: label,
        url: request.url(),
        error: request.failure().errorText,
      });
    }
  });
  page.on("request", (request) => {
    const url = request.url();
    const isLocal =
      url.startsWith(BASE) || url.startsWith(`http://127.0.0.1:${MOCK_PORT}`);
    if (!isLocal && !url.startsWith("data:") && !url.startsWith("blob:")) {
      report.external_requests.push({ page: label, url });
    }
  });
}

async function screenshot(page, filename, fullPage = false) {
  const file = path.join(SCREENSHOTS, filename);
  await page.screenshot({ path: file, fullPage });
  report.screenshots.push(path.relative(ROOT, file).replace(/\\/g, "/"));
}

async function step(name, fn) {
  currentStep = name;
  const started = Date.now();
  log(name);
  try {
    await fn();
    report.steps.push({ name, status: "passed", duration_ms: Date.now() - started });
  } catch (error) {
    report.steps.push({
      name,
      status: "failed",
      duration_ms: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

async function waitBoardReady(page, minGroups = 1, timeout = 15000) {
  await waitUntil(
    async () =>
      (await page.locator(".board-skeleton").count()) === 0 &&
      (await page.locator(".plan-group").count()) >= minGroups,
    `plan board with at least ${minGroups} groups`,
    timeout,
  );
}

async function checkCount(page, category) {
  return (await page.locator(`[data-testid="check-${category}"] .check-count`).innerText()).trim();
}

async function waitText(page, selector, text, timeout = 8000) {
  let last = "";
  await waitUntil(
    async () => {
      const locator = page.locator(selector).first();
      if ((await locator.count()) === 0) return false;
      last = (await locator.innerText()).replace(/\s+/g, " ").trim();
      return last.includes(text);
    },
    `${selector} contains "${text}"`,
    timeout,
  ).catch((error) => {
    throw new Error(`${error.message}; last text: ${last.slice(0, 220)}`);
  });
}

async function waitLinksCount(page, expected, timeout = 12000) {
  await waitUntil(
    async () => {
      const count = await page.locator(".link-row").count();
      if (count !== expected) return false;
      const tab = page.locator('[data-testid="links-tab-links"] .tab-count');
      return (await tab.count()) > 0 && (await tab.innerText()).trim() === String(expected);
    },
    `links list shows ${expected} rows`,
    timeout,
  );
}

async function clearFilters(page) {
  const button = page.locator(".clear-filters-btn").first();
  if ((await button.count()) > 0) await button.click();
  await waitUntil(
    async () => (await page.locator('[data-testid="filter-result-line"]').count()) === 0,
    "filters cleared",
  );
}

async function dismissToasts(page) {
  for (let round = 0; round < 4; round += 1) {
    const toasts = page.locator('[data-testid="toast"]');
    const count = await toasts.count();
    if (count === 0) {
      // A toast can be scheduled by an async action that finishes just after a
      // navigation/refresh. Require a quiet window before taking screenshots.
      await page.waitForTimeout(320);
      if ((await page.locator('[data-testid="toast"]').count()) === 0) return;
      continue;
    }
    for (let index = 0; index < count; index += 1) {
      const close = toasts.nth(index).locator(".toast-close");
      if ((await close.count()) > 0) await close.click().catch(() => undefined);
    }
    await page.waitForTimeout(220);
  }
}

async function scrollTop(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(150);
}

async function removeLink(page, featureId, storyId) {
  const key = `remove-link-${featureId}-${storyId}`;
  const button = page.locator(`[data-testid="${key}"]`);
  await button.scrollIntoViewIfNeeded();
  await button.click();
  await waitUntil(
    async () => (await button.innerText()).includes("确认移除"),
    "remove link confirmation",
  );
  await button.click();
}

async function newDemoPage(context, label) {
  const page = await context.newPage();
  monitor(page, label);
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="login-page"]');
  await page.click('[data-testid="demo-login"]');
  await waitBoardReady(page, 6);
  return page;
}

function stopProcess(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, "frontend", "dist", "index.html"))) {
    throw new Error("frontend/dist is missing. Run `npm run build` in frontend/ first.");
  }
  if (!fs.existsSync(PYTHON)) {
    throw new Error(`Python runtime not found at ${PYTHON}`);
  }

  log(`starting backend :${BACKEND_PORT} and mock PingCode :${MOCK_PORT}`);
  backend = spawn(
    PYTHON,
    ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(BACKEND_PORT), "--log-level", "warning"],
    {
      cwd: path.join(ROOT, "backend"),
      env: {
        ...process.env,
        SCRUM_VIEW_DATA_DIR: path.join(TEMP_DIR, "data"),
        APP_SECRET_KEY: "e2e-test-secret-change-me",
        PINGCODE_API_BASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
        ALLOW_DEMO: "true",
        COOKIE_SECURE: "false",
        PLAN_TIMEZONE: "Asia/Shanghai",
      },
      windowsHide: true,
      stdio: "ignore",
    },
  );
  mock = spawn(
    PYTHON,
    [path.join(ROOT, "backend", "tests", "mock_pingcode.py"), String(MOCK_PORT)],
    { cwd: path.join(ROOT, "backend"), windowsHide: true, stdio: "ignore" },
  );
  await httpReady(`${BASE}/api/health`);
  await httpReady(`http://127.0.0.1:${MOCK_PORT}/health`);

  browser = await chromium.launch({
    headless: true,
    executablePath: EDGE,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  monitor(page, "acceptance-browser");
  let quarterPeriodId = "";

  await step("登录页完整渲染且无外部依赖", async () => {
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="login-page"]');
    assert.equal(await page.title(), "Traceboard · Scrum 计划看板");
    assert.equal(await page.locator('[data-testid="token-input"]').getAttribute("type"), "password");
    assert.ok(await page.locator(".hero-illustration").isVisible());
    assert.ok(await page.locator('[data-testid="demo-login"]').isVisible());
    await screenshot(page, "00-login.png", true);
  });

  await step("演示登录进入团队计划检查页，产品需求、来源工单与交付链路完整呈现", async () => {
    await page.click('[data-testid="demo-login"]');
    await waitBoardReady(page, 6);
    quarterPeriodId = await page.locator('[data-testid="period-select"]').inputValue();
    assert.match(quarterPeriodId, /^\d{4}-Q[1-4]$/);
    assert.match(page.url(), /\/board\?/);
    assert.equal(new URL(page.url()).searchParams.get("period"), quarterPeriodId);
    // The old dashboard metric cards and health strip are intentionally gone.
    assert.equal(await page.locator(".metric-grid, .metric-card, .health-strip").count(), 0);
    assert.equal(await page.locator('[data-testid="kpi-total"]').count(), 0);
    const headerText = await page.locator(".topbar").innerText();
    for (const label of ["Traceboard", "团队计划", "追溯检查", "交付关联", "数据源", "林知夏", "演示数据"]) {
      assert.ok(headerText.includes(label), `topbar should include ${label}`);
    }
    assert.equal(await page.locator(".plan-group").count(), 6);
    assert.equal(await page.locator(".tree-row").count(), 47);
    // Idea roots expose source tickets converted from product management.
    assert.equal(await page.locator(".source-ticket-chip").count(), 6);
    const firstGroup = await page.locator('[data-testid="branch-demo-idea-101"]').innerText();
    assert.ok(firstGroup.includes("来源工单"));
    assert.ok(firstGroup.includes("NOVA-T101"));
    assert.ok(firstGroup.includes("希望企业邮箱账号可以直接单点登录"));
    assert.equal(await checkCount(page, "schedule"), "8");
    assert.equal(await checkCount(page, "assignee"), "4");
    assert.equal(await checkCount(page, "estimate"), "2");
    assert.equal(await checkCount(page, "traceability"), "6");
    assert.equal(await checkCount(page, "delivery"), "6");
    assert.ok((await page.locator(".rollup-line").count()) >= 12);
    assert.ok((await page.locator('.rollup-line[data-rollup-status="over"]').count()) >= 1);
    assert.ok((await page.locator('.rollup-line[data-rollup-status="incomplete"]').count()) >= 1);
    // Every problematic row is tinted across its full width; error rows are
    // stronger than warning rows, and problematic roots tint their group header.
    assert.ok((await page.locator(".tree-row.row-has-error").count()) >= 5);
    assert.ok((await page.locator(".tree-row.row-has-warning").count()) >= 1);
    assert.equal(await page.locator(".plan-group-head.group-has-error").count(), 1);
    assert.equal(await page.locator(".plan-group-head.group-has-warning").count(), 2);
    const errorRowBg = await page
      .locator(".tree-row.row-has-error")
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.ok(errorRowBg && errorRowBg !== "rgba(0, 0, 0, 0)", `error row should have a background, got ${errorRowBg}`);
    // The owner strip lists only owners of currently affected items.
    const ownerBar = page.locator('[data-testid="issue-owner-bar"]');
    await ownerBar.waitFor({ state: "visible" });
    assert.ok((await ownerBar.innerText()).includes("问题负责人"));
    assert.ok((await page.locator(".plan-head").innerText()).includes("追溯检查"));
    await screenshot(page, "01-board-quarter.png");
    await scrollTop(page);
    await screenshot(page, "01-board-quarter-full.png", true);
    report.counts.quarter = {
      total: 50,
      product_requirements: 4,
      source_tickets_shown: 6,
      plan_groups: await page.locator(".plan-group").count(),
      tree_rows: await page.locator(".tree-row").count(),
      check_tabs: {
        schedule: await checkCount(page, "schedule"),
        assignee: await checkCount(page, "assignee"),
        estimate: await checkCount(page, "estimate"),
        delivery: await checkCount(page, "delivery"),
        traceability: await checkCount(page, "traceability"),
      },
    };
  });

  await step("团队计划：Plan 团队视图门禁 + 个人视图成员泳道 + Sprint", async () => {
    await page.click('[data-testid="nav-team"]');
    await page.waitForSelector('[data-testid="team-quarter-view"]');
    await waitUntil(
      async () => (await page.locator(".team-gate-card").count()) >= 1,
      "demo team view gate cards",
      15000,
    );
    assert.equal(await page.locator('[data-testid="team-plan-view-team"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('[data-testid="team-gate-section"]').count(), 1);
    assert.equal(await page.locator(".team-gate-link").count(), await page.locator(".team-gate-card").count());
    const demoTeamRows = await page.locator(".team-overview-row").count();
    if (demoTeamRows === 0) {
      assert.ok(await page.locator('[data-testid="team-gate-empty"]').isVisible());
    } else {
      assert.ok((await page.locator(".team-overview-row").count()) >= 1);
      assert.ok((await page.locator(".team-member-chip").count()) >= 1);
      assert.ok((await page.locator(".overview-task-dot").count()) >= 1);
    }
    await screenshot(page, "15-team-plan.png");

    // The existing member-lane timeline is now the explicit personal view.
    await page.click('[data-testid="team-plan-view-personal"]');
    await page.waitForSelector('[data-testid="team-page"] .team-timeline');
    await waitUntil(
      async () => {
        const items = await page.locator(".team-item").count();
        const bars = await page.locator(".team-bar").count();
        const lanes = await page.locator(".team-lane").count();
        // Demo fixture dates are generated relative to "today"; keep the E2E
        // robust across midnight/quarter boundaries instead of hard-coding totals.
        return items >= 44 && bars >= 42 && lanes >= 7;
      },
      "demo team plan timeline",
      15000,
    );
    const planItemCount = await page.locator(".team-item").count();
    assert.equal(await page.locator('[data-testid="team-period-select"]').inputValue(), "2026-Q4");
    assert.ok((await page.locator('[data-testid="team-page"]').innerText()).includes("Plan"));
    assert.ok((await page.locator(".timeline-axis > span").count()) >= 12);
    assert.ok((await page.locator(".team-item.row-has-error").count()) >= 8);
    assert.ok((await page.locator(".team-item.row-has-warning").count()) >= 1);
    const laneNames = await page.locator(".team-lane-name").allInnerTexts();
    for (const name of ["林知夏", "周予安", "陈墨", "苏晴", "何川", "唐可"]) {
      assert.ok(laneNames.includes(name), `team timeline should include lane ${name}`);
    }
    // The undated item is grouped in its own "未排期" lane rather than silently dropped.
    assert.ok((await page.locator(".timeline-lane.is-unscheduled").innerText()).includes("未排期"));
    // Focus one member via the lane name: one lane, URL shareable, filter line explains it.
    await page.locator(".team-lane-name").filter({ hasText: "苏晴" }).first().click();
    await waitUntil(
      async () => {
        const count = await page.locator(".team-item").count();
        return (
          (await page.locator(".team-lane").count()) === 1 &&
          count >= 10 &&
          count < planItemCount &&
          new URL(page.url()).searchParams.get("person") === "demo-user-su"
        );
      },
      "demo team personal focus",
    );
    assert.ok((await page.locator('[data-testid="team-filter-line"]').innerText()).includes("聚焦：苏晴"));
    assert.equal(await page.locator('[data-testid="team-person-filter"]').inputValue(), "demo-user-su");
    await screenshot(page, "17-team-plan-personal.png");
    await page.click('[data-testid="team-clear-filters"]');
    await waitUntil(async () => (await page.locator(".team-item").count()) === planItemCount, "team filters cleared");

    // Sprint: only workitems committed to the active delivery sprint.
    await page.click('[data-testid="team-view-sprint"]');
    await waitUntil(
      async () => {
        const value = await page.locator('[data-testid="team-period-select"]').inputValue();
        const items = await page.locator(".team-item").count();
        const lanes = await page.locator(".team-lane").count();
        return (
          value.startsWith("sprint:") &&
          items >= 10 &&
          items <= 24 &&
          lanes >= 5 &&
          lanes <= 7
        );
      },
      "demo team sprint view",
      15000,
    );
    assert.ok((await page.locator(".team-bar").count()) >= 10);
    assert.equal(await page.locator(".timeline-axis > span").count(), 14);
    await screenshot(page, "16-team-plan-sprint.png");

    await page.click('[data-testid="nav-board"]');
    await waitBoardReady(page, 6);
    assert.equal(
      await page.locator('[data-testid="period-select"]').inputValue(),
      "2026-Q4",
    );
  });

  await step("问题筛选、负责人筛选与全文搜索会裁剪追溯路径", async () => {
    await page.click('[data-testid="check-schedule"]');
    await page.waitForSelector('[data-testid="check-schedule"][aria-pressed="true"]');
    await waitText(page, '[data-testid="filter-result-line"]', "命中 7 项");
    assert.equal(await page.locator(".plan-group").count(), 3);
    await screenshot(page, "10-schedule-filter.png");
    await clearFilters(page);

    await page.selectOption('[data-testid="person-filter"]', "unassigned");
    await waitText(page, '[data-testid="filter-result-line"]', "命中 4 项");
    assert.equal(await page.locator(".plan-group").count(), 2);
    await clearFilters(page);

    await page.fill('[data-testid="board-search"]', "ATLAS-320");
    await waitText(page, '[data-testid="filter-result-line"]', "命中 1 项");
    assert.equal(await page.locator('[data-testid="node-row-demo-wi-atlas-320"]').count(), 2);
    await clearFilters(page);

    // Ticket IDs are searchable too: searching a source ticket keeps its product requirement branch.
    await page.fill('[data-testid="board-search"]', "NOVA-T101");
    await waitText(page, '[data-testid="filter-result-line"]', "命中 1 项");
    assert.equal(await page.locator(".plan-group").count(), 1);
    const ticketSearchText = await page.locator(".plan-group").innerText();
    assert.ok(ticketSearchText.includes("NOVA-101"));
    assert.ok(ticketSearchText.includes("希望企业邮箱账号可以直接单点登录"));
    await clearFilters(page);
    assert.equal(await page.locator(".plan-group").count(), 6);

    // Quick filter by problem-item owner (including the unassigned bucket).
    await page.click('[data-testid="issue-owner-unassigned"]');
    await waitText(page, '[data-testid="filter-result-line"]', "仅问题项");
    await waitText(page, '[data-testid="filter-result-line"]', "命中 4 项");
    assert.equal(await page.locator(".plan-group").count(), 2);
    assert.equal(
      await page.locator('[data-testid="issues-only-toggle"]').getAttribute("aria-pressed"),
      "true",
    );
    await page.click('[data-testid="issues-only-toggle"]');
    await waitUntil(async () => {
      const line = page.locator('[data-testid="filter-result-line"]');
      return (await line.count()) > 0 && !(await line.innerText()).includes("仅问题项");
    }, "onlyIssues toggled off");
    await clearFilters(page);

    // The owner on a problematic row is also a one-click shortcut.
    await page.locator('[data-testid="quick-owner-demo-wi-atlas-312"]').click();
    await waitText(page, '[data-testid="filter-result-line"]', "仅问题项");
    await waitText(page, '[data-testid="filter-result-line"]', "命中 4 项");
    assert.equal(await page.locator(".plan-group").count(), 2);
    assert.equal(await page.locator('[data-testid="person-filter"]').inputValue(), "unassigned");
    await clearFilters(page);
    assert.equal(await page.locator(".plan-group").count(), 6);
  });

  await step("Sprint 规划只检查承诺项：成员负荷、任务窗口与周期切换", async () => {
    await page.click('[data-testid="view-sprint"]');
    await waitUntil(
      async () =>
        (await page.locator('[data-testid="period-select"]').inputValue()).startsWith("sprint:") &&
        !(await page.locator(".board-skeleton").count()),
      "sprint board",
      15000,
    );
    await waitText(page, ".scope-align", "对齐 3 个项目的迭代");
    await waitBoardReady(page, 2);
    assert.ok((await page.locator(".plan-group").count()) >= 2);
    assert.ok((await page.locator(".tree-row").count()) >= 8);
    assert.equal(await page.locator('[data-testid="check-delivery"]').count(), 0);
    await page.waitForSelector('[data-testid="sprint-load-panel"]');
    const loadPanel = await page.locator('[data-testid="sprint-load-panel"]').innerText();
    assert.ok(loadPanel.includes("8h = 80h / 人"));
    assert.ok(loadPanel.includes("何川") && loadPanel.includes("苏晴"));
    assert.ok((await page.locator(".sprint-load-card").count()) >= 4);
    assert.ok((await page.locator(".context-pill").count()) >= 1);
    assert.ok(Number(await checkCount(page, "schedule")) >= 1);
    await screenshot(page, "02-board-sprint.png");

    const options = await page
      .locator('[data-testid="period-select"] option')
      .evaluateAll((nodes) => nodes.map((node) => ({ value: node.value, text: node.textContent || "" })));
    assert.ok(options.length >= 2);
    const previous = options.find((option) => option.text.includes("Sprint 12"));
    const active = options.find((option) => option.text.includes("进行中"));
    assert.ok(previous && active);
    await page.selectOption('[data-testid="period-select"]', previous.value);
    await waitUntil(
      async () =>
        new URL(page.url()).searchParams.get("period") === previous.value &&
        !(await page.locator(".board-skeleton").count()) &&
        (await page.locator('[data-testid="period-select"]').inputValue()) === previous.value,
      "previous sprint board",
      15000,
    );
    assert.ok((await page.locator(".plan-group").count()) > 0);
    assert.equal(await page.locator('[data-testid="sprint-load-panel"]').count(), 1);
    await page.selectOption('[data-testid="period-select"]', active.value);
    await waitUntil(
      async () =>
        new URL(page.url()).searchParams.get("period") === active.value &&
        !(await page.locator(".board-skeleton").count()) &&
        (await page.locator('[data-testid="period-select"]').inputValue()) === active.value,
      "active sprint board",
      15000,
    );

    await page.click('[data-testid="view-quarter"]');
    await waitUntil(
      async () =>
        new URL(page.url()).searchParams.get("view") === "quarter" &&
        (await page.locator('[data-testid="period-select"]').inputValue()) === quarterPeriodId &&
        (await page.locator(".board-skeleton").count()) === 0,
      "quarter board restored",
      15000,
    );
    await waitBoardReady(page, 6);
    assert.equal(await page.locator(".plan-group").count(), 6);
  });

  await step("工作项抽屉展示日期、负责人与逐条检查解释", async () => {
    await page.locator('[data-testid="node-row-demo-wi-orbit-403"]').click();
    const inspector = page.locator('[data-testid="node-inspector"]');
    await inspector.waitFor({ state: "visible" });
    await page.waitForTimeout(250);
    const text = await inspector.innerText();
    assert.ok(text.includes("登录页端到端测试"));
    assert.ok(text.includes("未登记预估工时"));
    assert.ok(text.includes("ESTIMATE_MISSING"));
    await screenshot(page, "03-inspector.png");
    await page.keyboard.press("Escape");
    await inspector.waitFor({ state: "detached" });

    // Product requirement detail: origin tickets are first-class context.
    await page.locator('[data-testid="branch-demo-idea-101"] .plan-group-title').click();
    await inspector.waitFor({ state: "visible" });
    await page.waitForTimeout(250);
    const ideaText = await inspector.innerText();
    assert.ok(ideaText.includes("产品需求详情"));
    assert.ok(ideaText.includes("来源工单"));
    assert.ok(ideaText.includes("NOVA-T101"));
    assert.ok(ideaText.includes("星河零售"));
    assert.ok(ideaText.includes("产品需求不适用"));
    assert.ok(ideaText.includes("已关联 3 个特性"));
    await screenshot(page, "03-idea-inspector.png");
    await page.keyboard.press("Escape");
    await inspector.waitFor({ state: "detached" });
  });

  await step("导出当前看板 CSV 供规划会议留档", async () => {
    const downloadPromise = page.waitForEvent("download");
    await page.click('[data-testid="export-button"]');
    const download = await downloadPromise;
    fs.mkdirSync(path.dirname(EXPORT_FILE), { recursive: true });
    await download.saveAs(EXPORT_FILE);
    assert.match(download.suggestedFilename(), /^traceboard-.*\.csv$/);
    const buffer = fs.readFileSync(EXPORT_FILE);
    assert.ok(buffer.length > 10000);
    assert.deepEqual([...buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const text = buffer.toString("utf8");
    assert.ok(text.includes("计划周期,层级路径,层级深度,工作项编号,标题"));
    assert.ok(text.includes("来源工单"));
    assert.ok(text.includes("NOVA-T101"));
    assert.ok(text.includes("ORBIT-402"));
    assert.ok(text.includes("未填写负责人"));
    report.counts.csv_export_bytes = buffer.length;
  });

  await step("跨项目关联：智能候选采用、手动新建、移除与失效保护", async () => {
    await dismissToasts(page);
    await page.click('[data-testid="nav-links"]');
    await page.waitForSelector('[data-testid="links-page"]');
    await waitLinksCount(page, 12, 12000);
    assert.equal(await page.locator(".link-row").count(), 12);
    assert.equal(await page.locator('[data-testid="links-tab-suggestions"] .tab-count').innerText(), "1");
    await screenshot(page, "04-links.png");

    await page.click('[data-testid="links-tab-suggestions"]');
    const suggestion = page.locator(
      '[data-testid="suggestion-demo-wi-nova-203-demo-wi-atlas-312"]',
    );
    await suggestion.waitFor({ state: "visible" });
    const suggestionText = await suggestion.innerText();
    assert.ok(suggestionText.includes("NOVA-203") && suggestionText.includes("ATLAS-312"));
    await screenshot(page, "07-links-suggestions.png");
    await page.click('[data-testid="adopt-demo-wi-nova-203-demo-wi-atlas-312"]');
    await waitText(page, '[data-testid="links-tab-links"] .tab-count', "13");
    assert.equal(await page.locator('[data-testid="links-tab-suggestions"] .tab-count').innerText(), "0");
    await page.click('[data-testid="links-tab-links"]');
    await waitLinksCount(page, 13);
    await removeLink(page, "demo-wi-nova-203", "demo-wi-atlas-312");
    await waitLinksCount(page, 12);
    assert.equal(await page.locator('[data-testid="links-tab-suggestions"] .tab-count').innerText(), "1");

    await page.click('[data-testid="new-link-button"]');
    const picker = page.locator('[data-testid="link-picker"]');
    await picker.waitFor({ state: "visible" });
    await page.waitForSelector(".picker-result");
    await page.fill('[data-testid="picker-search-feature"]', "NOVA-207");
    await page.waitForSelector('[data-testid="picker-result-demo-wi-nova-207"]');
    await page.click('[data-testid="picker-result-demo-wi-nova-207"]');
    await page.fill('[data-testid="picker-search-story"]', "ORBIT-306");
    await page.waitForSelector('[data-testid="picker-result-demo-wi-orbit-306"]');
    await page.click('[data-testid="picker-result-demo-wi-orbit-306"]');
    await page.click('[data-testid="link-picker-submit"]');
    await picker.waitFor({ state: "detached" });
    await waitLinksCount(page, 13, 15000);
    await removeLink(page, "demo-wi-nova-207", "demo-wi-orbit-306");
    await waitLinksCount(page, 12);
    assert.equal(await page.locator(".link-row").count(), 12);
  });

  await step("设置页展示角色映射，保存并重新同步后看板保持一致", async () => {
    await page.click('[data-testid="nav-settings"]');
    await page.waitForSelector('[data-testid="settings-page"]');
    await page.waitForSelector('[data-testid="parent-project-select"]');
    assert.equal(
      await page.locator('[data-testid="product-select"]').inputValue(),
      "demo-product-nova",
    );
    assert.equal(
      await page.locator('[data-testid="parent-project-select"]').inputValue(),
      "demo-proj-nova",
    );
    assert.equal(await page.locator(".child-project-card").count(), 2);
    assert.equal(await page.locator('[data-testid="capacity-hours-input"]').inputValue(), "8");
    assert.equal(await page.locator('[data-testid="capacity-workdays-input"]').inputValue(), "5");
    assert.equal(await page.locator('[data-testid="capacity-near-input"]').inputValue(), "90");
    assert.equal(await page.locator('[data-testid="capacity-over-input"]').inputValue(), "100");
    assert.equal(await page.locator('[data-testid="estimate-under-input"]').inputValue(), "95");
    await page.fill('[data-testid="capacity-hours-input"]', "7.5");
    await page.fill('[data-testid="capacity-near-input"]', "85");
    await page.fill('[data-testid="capacity-over-input"]', "110");
    await page.fill('[data-testid="estimate-under-input"]', "90");
    await scrollTop(page);
    await page.waitForTimeout(300);
    await dismissToasts(page);
    await screenshot(page, "05-settings.png", true);
    await page.click('[data-testid="save-settings-button"]');
    await waitBoardReady(page, 6, 20000);
    assert.match(page.url(), /\/board/);
    await screenshot(page, "13-settings-saved-board.png");
    // Standards save immediately (after the existing sync flow): Sprint capacity
    // reflects the newly configured 7.5h day and custom thresholds.
    await page.click('[data-testid="view-sprint"]');
    await waitUntil(
      async () =>
        (await page.locator('[data-testid="sprint-load-panel"]').count()) === 1 &&
        (await page.locator('[data-testid="sprint-load-panel"]').innerText()).includes("7.5h = 75h / 人"),
      "sprint load with configured standards",
      15000,
    );
  });

  await step("退出登录清除服务端会话并回到登录页", async () => {
    await page.click('[data-testid="logout-button"]');
    await page.waitForSelector('[data-testid="login-page"]', { timeout: 12000 });
    assert.equal(await page.locator('[data-testid="login-page"]').count(), 1);
    assert.equal(await page.locator(".topbar").count(), 0);
  });
  // -------------------------------------------------------------- real PAT flow
  // Reuse the same page/context: closing a Chromium context right after a
  // download triggers an upstream Playwright/Edge teardown race on this host.
  const realPage = page;
  await step("真实个人令牌登录：首次配置并同步模拟 PingCode（含分页）", async () => {
    await realPage.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await realPage.waitForSelector('[data-testid="login-page"]');
    await realPage.click(".advanced-toggle");
    assert.equal(
      await realPage.locator('[data-testid="api-root-input"]').inputValue(),
      `http://127.0.0.1:${MOCK_PORT}`,
    );
    await realPage.fill('[data-testid="token-input"]', "pc-test-token");
    await realPage.click('[data-testid="login-submit"]');
    await realPage.waitForSelector('[data-testid="settings-page"]', { timeout: 20000 });
    await realPage.waitForSelector(".onboarding-callout");
    assert.equal(
      await realPage.locator('[data-testid="product-select"]').inputValue(),
      "demo-product-nova",
    );
    assert.equal(
      await realPage.locator('[data-testid="parent-project-select"]').inputValue(),
      "demo-proj-nova",
    );
    assert.equal(await realPage.locator(".child-project-card.is-selected").count(), 0);
    await realPage.click('[data-testid="child-toggle-demo-proj-atlas"]');
    await realPage.click('[data-testid="child-toggle-demo-proj-orbit"]');
    await waitUntil(
      async () => (await realPage.locator(".child-project-card.is-selected").count()) === 2,
      "two delivery projects selected",
    );
    await scrollTop(realPage);
    await screenshot(realPage, "11-real-onboarding-settings.png", true);
    await realPage.click('[data-testid="save-settings-button"]');
    await waitBoardReady(realPage, 17, 30000);
    assert.equal(await realPage.locator(".plan-group").count(), 17);
    const realQuarter = await realPage.locator('[data-testid="period-select"]').inputValue();
    assert.match(realQuarter, /^\d{4}-Q[1-4]$/);
    assert.equal(await checkCount(realPage, "schedule"), "4");
    assert.equal(await checkCount(realPage, "assignee"), "4");
    assert.equal(await checkCount(realPage, "estimate"), "2");
    assert.equal(await checkCount(realPage, "traceability"), "22");
    assert.ok((await realPage.locator('[data-testid="branch-demo-idea-101"]').innerText()).includes("NOVA-T101"));
    await dismissToasts(realPage);
    await scrollTop(realPage);
    await screenshot(realPage, "14-real-pat-board.png");
    report.counts.real_pat = {
      total: 50,
      auto_product: "demo-product-nova",
      auto_parent: "demo-proj-nova",
      delivery_projects: 2,
      quarter: realQuarter,
      plan_groups: 17,
      check_tabs_no_links: {
        schedule: await checkCount(realPage, "schedule"),
        assignee: await checkCount(realPage, "assignee"),
        estimate: await checkCount(realPage, "estimate"),
        traceability: await checkCount(realPage, "traceability"),
      },
    };
  });

  await step("真实工作区：空关联、候选发现、采用与移除", async () => {
    await realPage.click('[data-testid="nav-links"]');
    await realPage.waitForSelector('[data-testid="links-empty"]', { timeout: 12000 });
    assert.equal(await realPage.locator('[data-testid="links-tab-links"] .tab-count').innerText(), "0");
    assert.equal(await realPage.locator('[data-testid="links-tab-suggestions"] .tab-count').innerText(), "1");
    await screenshot(realPage, "12-real-links-empty.png");
    await realPage.click('[data-testid="links-tab-suggestions"]');
    await realPage.click('[data-testid="adopt-demo-wi-nova-203-demo-wi-atlas-312"]');
    await waitText(realPage, '[data-testid="links-tab-links"] .tab-count', "1");
    await realPage.click('[data-testid="links-tab-links"]');
    await waitLinksCount(realPage, 1);
    await removeLink(realPage, "demo-wi-nova-203", "demo-wi-atlas-312");
    await realPage.waitForSelector('[data-testid="links-empty"]', { timeout: 12000 });
    assert.equal(await realPage.locator('[data-testid="links-tab-suggestions"] .tab-count').innerText(), "1");
  });

  await step("真实工作区退出登录", async () => {
    await realPage.click('[data-testid="logout-button"]');
    await realPage.waitForSelector('[data-testid="login-page"]', { timeout: 12000 });
  });
  // -------------------------------------------------------------------- mobile
  const mobilePage = page;
  await step("移动端 390px：登录、顶部导航与校验口径抽屉无横向溢出", async () => {
    await mobilePage.setViewportSize({ width: 390, height: 844 });
    await mobilePage.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await mobilePage.waitForSelector('[data-testid="login-page"]');
    await screenshot(mobilePage, "08-mobile-login.png", true);
    await mobilePage.click('[data-testid="demo-login"]');
    await waitBoardReady(mobilePage, 6, 15000);
    const dims = await mobilePage.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(dims.scrollWidth <= dims.clientWidth + 1, JSON.stringify(dims));
    await screenshot(mobilePage, "06-mobile-board.png");
    await mobilePage.click('[data-testid="open-rules"]');
    await mobilePage.waitForSelector('[data-testid="rules-panel"]');
    await mobilePage.waitForTimeout(300);
    await screenshot(mobilePage, "09-mobile-rules.png");
    await mobilePage.keyboard.press("Escape");
    await mobilePage.locator('[data-testid="rules-panel"]').waitFor({ state: "detached" });
    await mobilePage.click('[data-testid="nav-links"]');
    await mobilePage.waitForSelector('[data-testid="links-page"]');
    const linksDims = await mobilePage.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(linksDims.scrollWidth <= linksDims.clientWidth + 1, JSON.stringify(linksDims));
  });
  // --------------------------------------------------------------- final checks
  await step("离线约束与运行错误检查", async () => {
    assert.deepEqual(report.external_requests, [], "The browser must not call external origins");
    assert.deepEqual(report.console_errors, [], "No console errors expected");
    assert.deepEqual(report.page_errors, [], "No uncaught page errors expected");
    assert.deepEqual(report.failed_requests, [], "No failed browser requests expected");
  });

  report.status = "passed";
  log("ALL STEPS PASSED");
}

try {
  await main();
} catch (error) {
  report.status = "failed";
  report.error = error instanceof Error ? error.stack || error.message : String(error);
  report.failed_step = currentStep;
  log(`FAILED at ${currentStep}: ${error instanceof Error ? error.message : error}`);
  try {
    if (browser) {
      const pages = browser.contexts().flatMap((context) => context.pages());
      const page = pages[pages.length - 1];
      if (page) {
        const file = path.join(QA_DIR, "e2e-failure.png");
        await page.screenshot({ path: file, fullPage: true });
        report.failure_screenshot = "qa/e2e-failure.png";
      }
    }
  } catch {
    // Ignore failure screenshot errors.
  }
  process.exitCode = 1;
} finally {
  report.finished_at = new Date().toISOString();
  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2), "utf8");
  // Closing the Playwright browser triggers a benign TargetClosedError race on
  // this Edge build after a download. Exiting the runner closes the transport
  // and lets the headless browser exit on its own.
  stopProcess(backend);
  stopProcess(mock);
  await sleep(350);
  try {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  } catch {
    // A still-closing handle can keep a temp DB file locked briefly on Windows;
    // the directory is gitignored and harmless if it cannot be removed now.
  }
  log(`report: ${path.relative(ROOT, REPORT_FILE)}`);
  log(`screenshots: ${report.screenshots.length}; status: ${report.status}`);
  // Let stdout flush before the Playwright transport finishes closing on Windows.
  await sleep(150);
  process.exit(process.exitCode || 0);
}
