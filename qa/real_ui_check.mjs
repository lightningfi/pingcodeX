/**
 * Read-only browser verification against the real PingCode RND workspace.
 *
 * Normally qa/run_real_ui_check.py passes the PAT in TB_TOKEN (never printed or
 * written). qa/real_cache_ui_check.py can instead run this check against a copy
 * of the real cache with a short-lived local QA session (TB_COOKIE), e.g. when
 * the live PAT session has been logged out. The dataset IDs live in
 * qa/real_env_projects.json (no credentials).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const WORKSPACE = path.resolve(ROOT, "..");
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(WORKSPACE, "node_modules", "playwright-core"));
const BASE = process.env.TB_BASE || "http://127.0.0.1:18080";
const TOKEN = process.env.TB_TOKEN;
const SESSION_COOKIE = process.env.TB_COOKIE;
const EDGE = process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const SCREENSHOTS = path.join(ROOT, "docs", "screenshots");
const STATE = JSON.parse(fs.readFileSync(path.join(__dirname, "real_env_projects.json"), "utf8"));
const SLEEP = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!TOKEN && !SESSION_COOKIE) throw new Error("TB_TOKEN or TB_COOKIE is required");

const i1 = STATE.ideas.I1;
const i2 = STATE.ideas.I2;
const s4 = STATE.stories.S4;
const s5 = STATE.stories.S5;
const t4b = STATE.tasks.T4b;
const t13b = STATE.tasks.T13b;
const feature12 = STATE.features.F12;
const unlinked = STATE.stories.S25;
const firstFeature = STATE.features.F1;

async function waitFor(predicate, label, timeout = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) return;
    await SLEEP(120);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitText(page, selector, text, timeout = 10000) {
  await waitFor(async () => {
    const locator = page.locator(selector).first();
    if ((await locator.count()) === 0) return false;
    return (await locator.innerText()).replace(/\s+/g, " ").includes(text);
  }, `${selector} includes "${text}"`, timeout);
}

async function checkCount(page, category) {
  return (await page.locator(`[data-testid="check-${category}"] .check-count`).innerText()).trim();
}

async function dismissToasts(page) {
  for (let round = 0; round < 3; round += 1) {
    const toasts = page.locator('[data-testid="toast"]');
    const count = await toasts.count();
    if (count === 0) {
      await page.waitForTimeout(250);
      if ((await page.locator('[data-testid="toast"]').count()) === 0) return;
      continue;
    }
    for (let index = 0; index < count; index += 1) {
      const close = toasts.nth(index).locator(".toast-close");
      if ((await close.count()) > 0) await close.click().catch(() => undefined);
    }
    await page.waitForTimeout(200);
  }
}

async function waitBoard(page, groupCount, periodPrefix = undefined, timeout = 20000) {
  await waitFor(async () => {
    if ((await page.locator(".board-skeleton").count()) > 0) return false;
    if (!(await page.locator('[data-testid="board-page"]').count())) return false;
    if ((await page.locator(".plan-group").count()) !== groupCount) return false;
    if (periodPrefix) {
      const value = await page.locator('[data-testid="period-select"]').inputValue();
      if (!value.startsWith(periodPrefix)) return false;
    }
    return true;
  }, `board with ${groupCount} plan groups`, timeout);
}

const browser = await chromium.launch({ headless: true, executablePath: EDGE });
let failed = false;
const errors = [];
const external = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  let session;
  if (SESSION_COOKIE) {
    await ctx.addCookies([
      { name: "traceboard_session", value: SESSION_COOKIE, url: BASE, httpOnly: true, sameSite: "Lax" },
    ]);
    const response = await ctx.request.get(`${BASE}/api/session`);
    assert.equal(response.status(), 200, "local QA cache session");
    session = await response.json();
    console.log("real UI check mode: local QA session against cached real data (no upstream calls)");
  } else {
    const login = await ctx.request.post(`${BASE}/api/session`, {
      data: { token: TOKEN, base_url: "https://open.pingcode.com" },
    });
    assert.equal(login.status(), 200, "real PAT login against local Traceboard");
    session = await login.json();
  }
  assert.equal(session.authenticated, true);
  assert.equal(session.workspace.synced_items, 85, "85 real project workitems synced");
  const csrf = session.csrf_token;

  const page = await ctx.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (
      !request.url().startsWith(BASE) &&
      !request.url().startsWith("data:") &&
      !request.url().startsWith("blob:")
    ) {
      external.push(request.url());
    }
  });

  // ---------------------------------------------------------- default: 2026 Q4
  await page.goto(`${BASE}/board?view=quarter&period=2026-Q4`, { waitUntil: "networkidle" });
  await waitBoard(page, 3, "2026-Q4");
  const topbar = await page.locator(".topbar").innerText();
  for (const label of ["Traceboard", "团队计划", "追溯检查", "交付关联", "数据源", "wang", "open.pingcode.com"]) {
    assert.ok(topbar.includes(label), `topbar should include ${label}`);
  }
  assert.equal(await page.locator(".metric-grid, .metric-card, .health-strip").count(), 0);
  assert.deepEqual(
    await page.locator(".plan-group-title").allInnerTexts(),
    [i1.title, STATE.ideas.I3.title, STATE.ideas.I5.title],
  );
  assert.deepEqual(
    [await checkCount(page, "schedule"), await checkCount(page, "assignee"), await checkCount(page, "estimate"), await checkCount(page, "delivery"), await checkCount(page, "traceability")],
    ["1", "1", "1", "7", "1"],
  );
  assert.ok((await page.locator(".rollup-line").count()) >= 12);
  assert.ok((await page.locator('.rollup-line[data-rollup-status="over"]').count()) >= 1);
  assert.equal(await page.locator(".source-ticket-chip").count(), 6);
  const idea1Group = await page.locator(`[data-testid="branch-${i1.id}"]`).innerText();
  for (const text of ["来源工单", "ACME-T1", "ACME-T2", "企业微信", "林知夏", "已计划"]) {
    assert.ok(idea1Group.includes(text), `ACME-1 group should include ${text}`);
  }
  // Real team members populate the assignee filter, not a single demo user.
  const peopleOptions = await page.locator('[data-testid="person-filter"] option').allInnerTexts();
  for (const name of ["林知夏", "周予安", "陈墨", "苏晴", "何川", "唐可"]) {
    assert.ok(peopleOptions.some((option) => option.includes(name)), `team member ${name} should be selectable`);
  }
  await page.screenshot({ path: path.join(SCREENSHOTS, "20-real-board-q4.png") });

  // Search by source-ticket ID in the real workspace.
  await page.fill('[data-testid="board-search"]', "ACME-T8");
  await waitText(page, '[data-testid="filter-result-line"]', "命中 1 项");
  assert.equal(await page.locator(".plan-group").count(), 1);
  assert.ok((await page.locator(".plan-group").innerText()).includes(STATE.ideas.I5.title));
  await page.click(".clear-filters-btn");
  await waitFor(async () => (await page.locator('[data-testid="filter-result-line"]').count()) === 0, "cleared ticket search");
  await waitBoard(page, 3, "2026-Q4");

  // ---------------------------------------------------------- full 2027 Q1 view
  await page.selectOption('[data-testid="period-select"]', "2027-Q1");
  await waitBoard(page, 8, "2027-Q1");
  await waitFor(async () => new URL(page.url()).searchParams.get("period") === "2027-Q1", "2027-Q1 URL");
  assert.deepEqual(
    [await checkCount(page, "schedule"), await checkCount(page, "assignee"), await checkCount(page, "estimate"), await checkCount(page, "delivery"), await checkCount(page, "traceability")],
    ["1", "1", "1", "13", "3"],
  );
  assert.equal(await page.locator(".plan-group").count(), 8);
  assert.equal(await page.locator(".tree-row").count(), 83);
  assert.equal(await page.locator(".source-ticket-chip").count(), 11);
  const q1Text = await page.locator('[data-testid="board-page"]').innerText();
  for (const text of ["开放平台 Webhook 事件订阅", "帮助中心改版视觉走查", "未关联产品需求的特性", "待关联特性的用户故事"]) {
    assert.ok(q1Text.includes(text), `Q1 board should include ${text}`);
  }
  // Deliberate real-data anomalies, visible without opening the inspector.
  assert.ok((await page.locator(`[data-testid="node-row-${s4.id}"]`).innerText()).includes("子项晚于父项完成"));
  assert.ok((await page.locator(`[data-testid="node-row-${t4b.id}"]`).innerText()).includes("未登记预估工时"));
  assert.ok((await page.locator(`[data-testid="node-row-${t13b.id}"]`).innerText()).includes("未填写负责人"));
  assert.ok((await page.locator(`[data-testid="node-row-${s5.id}"]`).innerText()).includes("故事未拆解任务"));
  assert.ok((await page.locator(`[data-testid="branch-${feature12.id}"]`).innerText()).includes("特性未关联产品需求"));
  assert.ok((await page.locator(`[data-testid="branch-${unlinked.id}"]`).innerText()).includes("故事未关联特性"));

  // Problematic rows are tinted across their full width, and the owner strip
  // lets the team quickly isolate one person's issue items.
  assert.ok((await page.locator(".tree-row.row-has-error").count()) >= 3);
  assert.ok((await page.locator(".tree-row.row-has-warning").count()) >= 1);
  assert.equal(await page.locator(".plan-group-head.group-has-warning").count(), 2);
  const errorRowBg = await page
    .locator(`[data-testid="node-row-${s4.id}"]`)
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.ok(
    errorRowBg && errorRowBg !== "rgba(0, 0, 0, 0)",
    `real error row should be red-tinted, got ${errorRowBg}`,
  );
  const ownerBar = page.locator('[data-testid="issue-owner-bar"]');
  await ownerBar.waitFor({ state: "visible" });
  const ownerBarText = await ownerBar.innerText();
  for (const name of ["苏晴", "唐可", "周予安", "未分配"]) {
    assert.ok(ownerBarText.includes(name), `issue owner bar should include ${name}`);
  }
  const suqingChip = page.locator(`[data-testid="issue-owner-${STATE.team.suqing.id}"]`);
  // Delivery rollup warnings (RND-3 / RND-8 / DLV-16) now also belong to 苏晴,
  // in addition to the original date containment and estimate gaps.
  assert.equal((await suqingChip.locator(".owner-quick-count").innerText()).trim(), "5");
  await suqingChip.click();
  await waitFor(
    async () =>
      (await page.locator(".plan-group").count()) >= 1 &&
      (await page.locator('[data-testid="filter-result-line"]').innerText()).includes("命中 5 项"),
    "苏晴 problem-item quick filter",
  );
  const quickLine = await page.locator('[data-testid="filter-result-line"]').innerText();
  assert.ok(quickLine.includes("仅问题项"));
  assert.ok(
    (await page.locator(".plan-group").filter({ hasText: i1.title }).count()) >= 1,
    "苏晴 issue filter should keep the ACME-1 trace group",
  );
  assert.ok((await page.locator(".tree-row").count()) >= 5);
  assert.ok((await page.locator(".tree-row.row-has-error").count()) >= 2);
  assert.ok((await page.locator(".tree-row.row-has-warning").count()) >= 1);
  await page.screenshot({ path: path.join(SCREENSHOTS, "27-real-owner-filter.png") });
  await suqingChip.click();
  await waitBoard(page, 8, "2027-Q1");

  // Clicking the owner inside a problem row is a shortcut to the same filter
  // (and must not open the inspector).
  await page.locator(`[data-testid="quick-owner-${t13b.id}"]`).click();
  await waitFor(
    async () =>
      (await page.locator(".plan-group").count()) === 1 &&
      (await page.locator('[data-testid="filter-result-line"]').innerText()).includes("命中 1 项") &&
      (await page.locator('[data-testid="node-inspector"]').count()) === 0,
    "row-owner quick filter without opening inspector",
  );
  assert.equal(await page.locator('[data-testid="person-filter"]').inputValue(), "unassigned");
  assert.equal(await page.locator(".tree-row").count(), 3);
  assert.ok((await page.locator('[data-testid="filter-result-line"]').innerText()).includes("仅问题项"));
  await page.click(".clear-filters-btn");
  await waitFor(async () => (await page.locator('[data-testid="filter-result-line"]').count()) === 0, "cleared row-owner filter");
  await waitBoard(page, 8, "2027-Q1");

  await page.screenshot({ path: path.join(SCREENSHOTS, "21-real-board-q1.png") });

  // Export the Q1 board with the real dataset and check the source-ticket column.
  const downloadPromise = page.waitForEvent("download");
  await page.click('[data-testid="export-button"]');
  const download = await downloadPromise;
  const exportFile = path.join(ROOT, "qa", "real-board-q1.csv");
  await download.saveAs(exportFile);
  const csv = fs.readFileSync(exportFile, "utf8");
  for (const text of ["来源工单", "ACME-T1", "RND-", "DLV-", "周予安", "产品需求关联", "本地跨项目关联"]) {
    assert.ok(csv.includes(text), `real CSV export should include ${text}`);
  }
  await dismissToasts(page);

  // ---------------------------------------------------- real idea inspector
  await page.locator(`[data-testid="branch-${i1.id}"] .plan-group-title`).click();
  const inspector = page.locator('[data-testid="node-inspector"]');
  await inspector.waitFor({ state: "visible" });
  await page.waitForTimeout(300);
  const ideaText = await inspector.innerText();
  for (const text of ["产品需求详情", "来源工单", "ACME-T1", "ACME-T2", "星河零售", "产品需求不适用", "已关联 2 个特性", "林知夏"]) {
    assert.ok(ideaText.includes(text), `idea inspector should include ${text}`);
  }
  await page.screenshot({ path: path.join(SCREENSHOTS, "22-real-idea-inspector.png") });
  await page.keyboard.press("Escape");
  await inspector.waitFor({ state: "detached" });

  // ---------------------------------------------------- real task inspector
  await page.locator(`[data-testid="node-row-${t13b.id}"]`).click();
  await inspector.waitFor({ state: "visible" });
  await page.waitForTimeout(250);
  const taskText = await inspector.innerText();
  for (const text of ["升级通知与主管工作台联动验证", "未填写负责人", "ASSIGNEE_MISSING", "PingCode 原生父子关系", "4 小时"]) {
    assert.ok(taskText.includes(text), `task inspector should include ${text}`);
  }
  await page.screenshot({ path: path.join(SCREENSHOTS, "23-real-task-checks.png") });
  await page.keyboard.press("Escape");
  await inspector.waitFor({ state: "detached" });

  // ------------------------------------------------------- real Sprint window
  await page.click('[data-testid="view-sprint"]');
  await waitBoard(page, 3, "sprint:");
  await waitText(page, ".scope-align", "对齐 1 个项目的迭代");
  assert.deepEqual(
    [await checkCount(page, "schedule"), await checkCount(page, "assignee"), await checkCount(page, "estimate"), await checkCount(page, "traceability")],
    ["12", "0", "0", "0"],
  );
  assert.equal(await page.locator('[data-testid="check-delivery"]').count(), 0);
  // 25 Sprint commitments + 8 trace-context ancestors (3 ideas + 5 features).
  assert.equal(await page.locator(".tree-row").count(), 30);
  assert.ok((await page.locator(".context-pill").count()) >= 8);
  const realLoadPanel = page.locator('[data-testid="sprint-load-panel"]');
  await realLoadPanel.waitFor({ state: "visible" });
  const realLoadText = await realLoadPanel.innerText();
  for (const text of ["10 个工作日 × 8h = 80h / 人", "苏晴", "78h / 80h", "97.5%", "接近满载", "陈墨", "54h / 80h", "周予安", "8h / 80h"]) {
    assert.ok(realLoadText.includes(text), `real sprint load panel should include ${text}`);
  }
  assert.equal(await page.locator(".sprint-load-card").count(), 3);
  // The 3 fully-outside tasks and 9 late-finishing tasks are task-window issues.
  assert.equal(await page.locator(".tree-row.row-has-error").count(), 3);
  assert.equal(await page.locator(".tree-row.row-has-warning").count(), 9);
  await page.screenshot({ path: path.join(SCREENSHOTS, "24-real-board-sprint.png") });

  // First feature row should carry the native idea relation pill and a team assignee.
  await page.click('[data-testid="view-quarter"]');
  await waitBoard(page, 3, "2026-Q4");
  await page.selectOption('[data-testid="period-select"]', "2027-Q1");
  await waitBoard(page, 8, "2027-Q1");
  const f1Row = await page.locator(`[data-testid="node-row-${firstFeature.id}"]`).innerText();
  for (const text of ["需求关联", "周予安", firstFeature.key, "36 h", "企业微信扫码登录与技能组工作台"]) {
    assert.ok(f1Row.includes(text), `F1 row should include ${text}: ${f1Row.replace(/\s+/g, " ")}`);
  }

  // ------------------------------------------------------------- real links
  await page.click('[data-testid="nav-links"]');
  await page.waitForSelector(".link-row");
  await waitFor(async () => (await page.locator(".link-row").count()) === 24, "24 real local delivery links");
  const linksText = await page.locator(".links-list").innerText();
  for (const text of ["RND-", "DLV-", "邮件渠道工单导入与去重"]) {
    assert.ok(linksText.includes(text), `links page should include ${text}`);
  }
  await page.screenshot({ path: path.join(SCREENSHOTS, "25-real-links.png") });

  // ------------------------------------------------------------ real settings
  await page.click('[data-testid="nav-settings"]');
  await page.waitForSelector('[data-testid="product-select"]');
  assert.equal(await page.locator('[data-testid="product-select"]').inputValue(), STATE.product.id);
  assert.equal(await page.locator('[data-testid="parent-project-select"]').inputValue(), STATE.projects.RND.id);
  assert.equal(await page.locator(".child-project-card.is-selected").count(), 1);
  const settingsText = await page.locator(".settings-main").innerText();
  for (const text of ["Acme 客户服务云", "Acme 研发平台", "Acme 交付平台", "特性类型", "用户故事类型", "任务类型"]) {
    assert.ok(settingsText.includes(text), `settings should include ${text}`);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(SCREENSHOTS, "26-real-settings.png"), fullPage: true });

  // API-level cross-check of the real aggregate facts (UI no longer shows KPI cards).
  const q1Board = await ctx.request.get(`${BASE}/api/board?view=quarter&period=2027-Q1`);
  const q1 = await q1Board.json();
  assert.equal(q1.summary.total_items, 91);
  assert.deepEqual(q1.summary.by_role, { requirement: 6, feature: 12, story: 25, task: 48, other: 0 });
  assert.deepEqual(q1.summary.issue_counts, { schedule: 1, assignee: 1, estimate: 1, traceability: 3, delivery: 13, error: 8, warning: 11 });
  assert.equal(q1.summary.estimate.missing, 1);
  assert.equal(q1.summary.assignee.missing, 1);
  assert.equal(q1.summary.traceability.score, 98);
  assert.equal(q1.requirements.length, 6);
  assert.equal(q1.orphan_features.length, 1);
  assert.equal(q1.unlinked_stories.length, 1);
  assert.equal(q1.requirements[0].source_kind, "ship_idea");
  assert.equal(q1.requirements[0].tickets[0].key, "ACME-T1");
  assert.equal(q1.requirements[0].children[0].link_kind, "idea");

  // ------------------------------------------ team plan · Plan team view default
  await page.goto(`${BASE}/team?view=quarter&period=2027-Q1`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="team-quarter-view"]');
  await waitFor(
    async () => (await page.locator('[data-testid="team-view-timeline"] .team-req-group').count()) === 2,
    "real team overview 2 requirement groups",
  );
  // Gate: ACME-2 and ACME-5 have all children in Q1 and zero errors; warnings remain.
  assert.equal(await page.locator(".team-req-group").count(), 2);
  assert.equal(await page.locator(".team-bar-requirement").count(), 2);
  // Every feature / story / task owns one horizontal bar row with key + title inside.
  assert.equal(await page.locator(".team-bar-feature").count(), 4);
  assert.equal(await page.locator(".team-bar-story").count(), 8);
  assert.equal(await page.locator(".team-bar-task").count(), 16);
  // Every bar shows its assignee avatar (requirement / feature / story / task).
  assert.equal(await page.locator(".team-bar .team-bar-avatar").count(), 30);
  assert.equal(await page.locator(".team-bar-requirement .team-bar-avatar").count(), 2);
  assert.equal(await page.locator(".team-bar-feature .team-bar-avatar").count(), 4);
  assert.equal(await page.locator(".team-bar-story .team-bar-avatar").count(), 8);
  assert.equal(await page.locator(".team-bar-task .team-bar-avatar").count(), 16);
  const firstTaskAvatar = page.locator(".team-bar-task .team-bar-avatar").first();
  assert.ok((await firstTaskAvatar.innerText()).trim().length >= 1);
  assert.ok(((await firstTaskAvatar.getAttribute("title")) || "").includes("负责人："));
  assert.ok(
    (await firstTaskAvatar.evaluate((element) => getComputedStyle(element).backgroundColor)) !==
      "rgba(0, 0, 0, 0)",
  );
  // 3 feature warnings (RND-3, RND-4, RND-8) + 1 story warning (DLV-16).
  assert.equal(await page.locator(".team-bar.has-warning").count(), 4);
  // The requirement span is derived from the earliest RND start and latest RND finish.
  const stsp2Row = await page.locator('[data-testid="team-overview-ACME-2"]').innerText();
  assert.ok(stsp2Row.includes("2027.02.01") && stsp2Row.includes("03.26"));
  assert.ok(stsp2Row.includes("派生"));
  const stsp5Row = await page.locator('[data-testid="team-overview-ACME-5"]').innerText();
  assert.ok(stsp5Row.includes("2026.12.14") && stsp5Row.includes("2027.02.26"));
  assert.ok((await page.locator('[data-testid="team-warning-summary-ACME-2"]').innerText()).includes("2 个提醒"));
  assert.ok((await page.locator('[data-testid="team-warning-summary-ACME-5"]').innerText()).includes("2 个提醒"));
  const warningSummaryTitle = await page.locator('[data-testid="team-warning-summary-ACME-2"]').getAttribute("title");
  assert.ok(warningSummaryTitle.includes("RND-3｜拆分预估低于父项"));
  // Hover info on a warning bar/dot carries the specific issue message.
  const featureWarningTitle = await page.locator('[data-testid="team-feature-RND-3"]').getAttribute("title");
  assert.ok(featureWarningTitle.includes("特性 RND-3"));
  assert.ok(featureWarningTitle.includes("负责人："));
  assert.ok(featureWarningTitle.includes("拆分预估低于父项"));
  const storyWarningTitle = await page.locator('[data-testid="team-story-DLV-16"]').getAttribute("title");
  assert.ok(storyWarningTitle.includes("用户故事 DLV-16"));
  assert.ok(storyWarningTitle.includes("拆分预估低于父项"));
  const taskHoverTitle = await page.locator('[data-testid="team-task-DLV-35"]').getAttribute("title");
  assert.ok(taskHoverTitle.includes("任务 DLV-35"));
  assert.ok(taskHoverTitle.includes("负责人："));
  // Clicking a warning bar opens the existing inspector with the issue explanation.
  await page.locator('[data-testid="team-feature-RND-3"]').click();
  await page.waitForSelector('[data-testid="node-inspector"]');
  assert.ok((await page.locator('[data-testid="node-inspector"]').innerText()).includes("拆分预估低于父项"));
  await page.keyboard.press("Escape");
  await page.locator('[data-testid="node-inspector"]').waitFor({ state: "detached" });
  assert.equal(await page.locator(".team-member-chip").count(), 4);
  assert.ok((await page.locator('[data-testid="team-member-focus-' + STATE.team.suqing.id + '"]').count()) === 1);
  assert.ok((await page.locator('[data-testid="team-member-focus-' + STATE.team.linzhixia.id + '"]').count()) === 0);
  // Four requirements are gated out; reasons and links to their trace branch exist.
  assert.equal(await page.locator(".team-gate-card").count(), 4);
  const gate1 = await page.locator('[data-testid="team-gate-ACME-1"]').innerText();
  assert.ok(gate1.includes("存在 4 个错误："));
  assert.ok(gate1.includes("拆分预估超出父项 ×2"));
  assert.ok(gate1.includes("子项晚于父项完成"));
  assert.ok(gate1.includes("未登记预估工时"));
  assert.ok(gate1.includes("1 个子项不在所选季度：DLV-26"));
  assert.ok(gate1.includes("另有 3 个提醒（不阻止展示）"));
  const gate3 = await page.locator('[data-testid="team-gate-ACME-3"]').innerText();
  assert.ok(gate3.includes("存在 1 个错误：未填写负责人"));
  assert.ok(gate3.includes("另有 1 个提醒（不阻止展示）"));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(180);
  await page.screenshot({ path: path.join(SCREENSHOTS, "28-real-team-plan.png") });
  await page.locator(".team-gate-section").scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(SCREENSHOTS, "31-real-team-gate.png") });
  await page.evaluate(() => window.scrollTo(0, 0));

  // Top member filter: focusing one member hides every bar row that belongs to
  // someone else and reports how many rows are hidden.
  await page.locator(`[data-testid="team-member-focus-${STATE.team.suqing.id}"]`).click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="team-member-filter-status"]').innerText()).includes("仅看：苏晴") &&
      (await page.locator(".team-bars-hidden-note").count()) > 0 &&
      (await page.locator(".team-bar-task").count()) > 0 &&
      (await page.locator(".team-bar-requirement").count()) === 2,
    "real team view member focus",
  );
  const focusedTaskTitles = await page.locator(".team-bar-task").evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("title") || ""),
  );
  assert.ok(focusedTaskTitles.length < 16);
  assert.ok(focusedTaskTitles.every((title) => title.includes("负责人：苏晴")));
  await page.locator('[data-testid="team-member-show-all"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="team-member-filter-status"]').innerText()).includes("当前显示全部成员"),
    "real team view member filter reset",
  );
  await page.locator(`[data-testid="team-member-hide-${STATE.team.chenmo.id}"]`).click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="team-member-filter-status"]').innerText()).includes("已屏蔽：陈墨") &&
      (await page.locator(".team-bars-hidden-note").count()) > 0,
    "real team view member hide",
  );
  await page.locator('[data-testid="team-member-show-all"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="team-member-filter-status"]').innerText()).includes("当前显示全部成员"),
    "real team view member hide reset",
  );
  // A personal-colored task bar exists (inline color) and the gate link opens the
  // exact ACME-1 requirement branch in trace-check.
  const taskBarColor = await page
    .locator(".team-bar-task")
    .first()
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.ok(taskBarColor && taskBarColor !== "rgba(0, 0, 0, 0)");
  await page.locator('[data-testid="team-gate-link-ACME-1"]').click();
  await waitFor(
    async () =>
      new URL(page.url()).pathname === "/board" &&
      new URL(page.url()).searchParams.get("focus") === i1.id &&
      new URL(page.url()).searchParams.get("period") === "2027-Q1",
    "gate link to trace-check ACME-1",
  );
  await waitBoard(page, 8, "2027-Q1");
  assert.ok((await page.locator(`[data-testid="branch-${i1.id}"]`).count()) === 1);
  await page.waitForTimeout(450);
  assert.ok(
    (await page.locator(`[data-testid="branch-${i1.id}"]`).getAttribute("class") || "").includes("branch-focus-target"),
  );
  await page.screenshot({ path: path.join(SCREENSHOTS, "32-real-team-trace-focus.png") });
  await page.goBack({ waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="team-quarter-view"]');
  await waitFor(
    async () => (await page.locator('[data-testid="team-view-timeline"] .team-req-group').count()) === 2,
    "team view restored after trace jump",
  );

  // Personal view keeps the original member-lane timeline (same data as before).
  await page.click('[data-testid="team-plan-view-personal"]');
  await page.waitForSelector('[data-testid="team-page"] .team-timeline');
  await waitFor(async () => (await page.locator(".team-item").count()) === 84, "real team plan 84 scheduled items");
  const laneIds = await page.locator("section.team-lane:not(.is-unscheduled)").evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("data-testid") || ""),
  );
  assert.equal(laneIds.length, 6);
  assert.ok(laneIds.includes(`team-lane-${STATE.team.suqing.id}`));
  assert.ok(!laneIds.includes(`team-lane-${STATE.team.linzhixia.id}`));
  assert.equal(await page.locator(".team-bar").count(), 84);
  assert.equal(await page.locator(".team-item.row-has-error").count(), 8);
  assert.equal(await page.locator(".team-item.row-has-warning").count(), 10);
  assert.ok((await page.locator(".timeline-axis > span").count()) >= 12);
  const suqingLane = page.locator(`[data-testid="team-lane-${STATE.team.suqing.id}"]`);
  const suqingLaneText = await suqingLane.innerText();
  assert.ok(suqingLaneText.includes("40 项"));
  assert.ok(suqingLaneText.includes("5 问题"));
  const f1TeamItem = page.locator(`[data-testid="team-item-${firstFeature.id}"]`);
  assert.ok((await f1TeamItem.innerText()).includes("企业微信扫码登录与技能组工作台"));
  assert.ok((await f1TeamItem.innerText()).includes(firstFeature.key));
  assert.ok((await f1TeamItem.innerText()).includes("ACME-1"));
  assert.ok((await page.locator(`[data-testid="team-lane-${STATE.team.zhouyuan.id}"]`).innerText()).includes("周予安"));

  // Focus a single member: one lane, 40 items, URL is shareable.
  await page.locator(`[data-testid="team-lane-focus-${STATE.team.suqing.id}"]`).click();
  await waitFor(
    async () =>
      (await page.locator(".team-item").count()) === 40 &&
      (await page.locator(".team-lane").count()) === 1 &&
      new URL(page.url()).searchParams.get("person") === STATE.team.suqing.id,
    "real team plan personal focus",
  );
  assert.ok((await page.locator('[data-testid="team-filter-line"]').innerText()).includes("聚焦：苏晴"));
  assert.ok((await page.locator(".team-empty").count()) === 0);
  await page.screenshot({ path: path.join(SCREENSHOTS, "29-real-team-personal.png") });
  await page.click('[data-testid="team-clear-filters"]');
  await waitFor(async () => (await page.locator(".team-item").count()) === 84, "real team plan filters cleared");

  // Sprint view uses the existing delivery Sprint commitments (25 items, 3 members).
  // Three committed items are scheduled after the Sprint window and therefore
  // show a "日期不在窗口内" marker instead of a bar.
  await page.click('[data-testid="team-view-sprint"]');
  await waitFor(
    async () => {
      const value = await page.locator('[data-testid="team-period-select"]').inputValue();
      return value.startsWith("sprint:") && (await page.locator(".team-item").count()) === 25;
    },
    "real team sprint view",
  );
  await waitFor(async () => (await page.locator(".team-lane").count()) === 3, "real sprint team lanes");
  assert.equal(await page.locator(".team-bar").count(), 22);
  assert.equal(await page.locator(".timeline-offrange").count(), 3);
  assert.ok((await page.locator('[data-testid="team-page"]').innerText()).includes("Sprint 2027-01"));
  await page.screenshot({ path: path.join(SCREENSHOTS, "30-real-team-sprint.png") });
  console.log("real team plan:", { team_view_requirements: 2, team_view_overview_rows: 2, feature_bars: 4, story_dots: 8, task_dots: 16, team_view_gates: 4, personal_items: 84, sprint_items: 25, sprint_bars: 22, sprint_offrange: 3, sprint_lanes: 3 });

  console.log("REAL_UI_CHECK_OK");
  console.log("real Q4:", { groups: 3, tickets_shown: 6, checks: { schedule: 1, assignee: 1, estimate: 1, delivery: 7, traceability: 1 } });
  console.log("real Q1:", {
    items: q1.summary.total_items,
    roles: q1.summary.by_role,
    issues: q1.summary.issue_counts,
    groups: 8,
    tree_rows: 83,
    tickets_shown: 11,
    traceability_score: q1.summary.traceability.score,
  });
  console.log("real sprint:", { groups: 3, tree_rows: 30, aligned_projects: 1, load: "苏晴 78/80h near" });
  console.log("real settings:", { product: "Acme 客户服务云", sts_project: "Acme 研发平台", delivery: "Acme 交付平台", local_links: 24 });
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);

  if (!SESSION_COOKIE) {
    const logout = await ctx.request.delete(`${BASE}/api/session`, {
      headers: { "X-CSRF-Token": csrf },
    });
    assert.equal(logout.status(), 200);
  }
} catch (error) {
  failed = true;
  console.error("REAL_UI_CHECK_FAILED", error instanceof Error ? error.stack || error.message : error);
  if (errors.length) console.error("console errors:", errors);
  if (external.length) console.error("external requests:", external);
}
await SLEEP(250);
process.exit(failed ? 1 : 0);
