# 依赖清单与离线资产

本文件列出项目直接使用的依赖及用途。**完整解析结果**以锁文件/自动生成的明细为准：

- Python 运行时：`backend/requirements.lock`（22 个包），直接依赖声明在 `backend/requirements.txt`。
- Python 开发/测试：`backend/requirements-dev.lock`（27 个包 = 22 个运行时 + 5 个测试工具）。
- 前端：`frontend/package.json` 声明直接依赖，`frontend/package-lock.json` 锁定 119 条（含 esbuild/rollup 的各平台可选二进制；实际 Linux/Windows 安装只落盘当前平台所需包）。
- 可读完整列表：`docs/python-packages.txt`、`docs/npm-packages.txt`。

> 版本核对日期：2026-12-28。Python 依赖来自公开包仓库并已收集到 `vendor/`；前端生产构建及其自托管字体静态资源已随 `frontend/dist` 提供，生产运行不需要公网访问，也不需要 Node.js。新增 `@excalidraw/excalidraw@0.18.1` 用于构建前端（npm 版本锁定见 `frontend/package-lock.json`）；离线发布包直接使用已构建的 `dist`，运行时不依赖 npm/Node。页面验收确认访问白板时零外部请求（字体也来自自托管目录）。

## 1. 后端 Python 直接依赖（Python 3.11）

| 依赖 | 固定版本 | 用途 |
| --- | --- | --- |
| `fastapi` | 0.168.5 | HTTP API、依赖注入、请求/响应校验、OpenAPI 模式 |
| `uvicorn` | 0.58.0 | ASGI 服务器（生产单 worker） |
| `httpx` | 0.29.0 | 异步访问 PingCode Open API v2（`AsyncClient`、超时、重试） |
| `pydantic` | 2.14.4 | 请求体、工作区设置与关联模型校验 |
| `cryptography` | 51.0.1 | Fernet 对称加密：服务端会话与 PAT 的静态加密 |
| `tzdata` | 2026.6 | IANA 时区数据（Windows / 精简容器中的 `zoneinfo` 依赖） |

### 开发/测试直接依赖

| 依赖 | 固定版本 | 用途 |
| --- | --- | --- |
| `pytest` | 9.2.0 | 56 个后端单元/接口测试 |

### 运行时传递依赖（完整 22 个）

| 包 | 版本 | 引入原因 / 作用 |
| --- | --- | --- |
| `annotated-doc` | 0.0.7 | FastAPI 依赖（文档注解元数据） |
| `annotated-types` | 0.8.0 | Pydantic 类型约束 |
| `anyio` | 4.16.0 | FastAPI/Starlette/httpx 异步兼容层 |
| `certifi` | 2026.11.20 | httpx TLS CA 证书包 |
| `cffi` | 2.1.1 | cryptography 的 C 绑定依赖 |
| `click` | 8.5.1 | uvicorn CLI |
| `colorama` | 0.4.6 | click 在 Windows 上的终端颜色（跨平台锁文件保留） |
| `cryptography` | 51.0.1 | 直接依赖 |
| `fastapi` | 0.168.5 | 直接依赖 |
| `h11` | 0.16.0 | httpcore/uvicorn 的 HTTP/1.1 实现 |
| `httpcore` | 1.0.9 | httpx 的传输层 |
| `httpx` | 0.29.0 | 直接依赖 |
| `idna` | 3.22 | 国际化域名处理（anyio/httpx） |
| `opentelemetry-api` | 1.46.2 | FastAPI 0.168.5 的传递依赖（未额外配置导出器） |
| `pycparser` | 3.12 | cffi 的 C 声明解析依赖 |
| `pydantic` | 2.14.4 | 直接依赖 |
| `pydantic-core` | 2.50.5 | Pydantic v2 的 Rust 核心扩展（cp311 wheel） |
| `starlette` | 1.11.2 | FastAPI 的 ASGI 框架基础 |
| `typing-extensions` | 4.16.0 | 类型注解向后兼容 |
| `typing-inspection` | 0.4.5 | Pydantic/FastAPI 类型内省 |
| `tzdata` | 2026.6 | 直接依赖 |
| `uvicorn` | 0.58.0 | 直接依赖 |

测试工具额外传递依赖（5 个）：`iniconfig==2.3.1`、`packaging==26.4`、`pluggy==1.7.0`、`pygments==2.21.1`、`pytest==9.2.0`。

> 说明：`fastapi==0.168.5` 在 2026-12 的上游元数据中要求 `opentelemetry-api`，因此它出现在运行时锁内；Traceboard 没有配置任何 Telemetry Exporter，也不会向外部发送追踪数据。

## 2. 前端直接依赖（Vite + React + TypeScript）

### 运行时（打入生产 JS；Excalidraw 相关依赖仅在 /whiteboard 懒加载）

| 依赖 | 固定版本 | 用途 |
| --- | --- | --- |
| `react` | 18.3.1 | UI 视图层 |
| `react-dom` | 18.3.1 | DOM 渲染 |
| `react-router-dom` | 6.30.6 | 客户端路由、URL 查询参数、404/跳转 |
| `lucide-react` | 0.468.0 | 本地打包的 SVG 图标（无外部图标字体） |
| `@excalidraw/excalidraw` | 0.18.1 | MIT；Excalidraw 画布与场景工具。仅在 `/whiteboard` 路由懒加载（含 Mermaid/KaTeX 等按需子块）；字体 234 个文件（约 12.5 MB）复制到 `frontend/public/excalidraw-assets/fonts` 自托管，未使用 CDN |

基础运行时传递包：`react-router@6.30.6`、`@remix-run/router@1.23.4`、`scheduler@0.23.2`、`js-tokens@4.0.0`、`loose-envify@1.4.0`；Excalidraw 0.18.1 还带来一组**懒加载**的前端传递依赖（如 Mermaid、KaTeX、cytoscape 等，完整解析见 `frontend/package-lock.json`）。主入口 chunk 仍约 331.75 kB（gzip 102.54 kB）；白板入口与大型依赖拆分为独立静态 chunk，首次进入 `/whiteboard` 时按需加载。

### 构建/开发依赖

| 依赖 | 固定版本 | 用途 |
| --- | --- | --- |
| `vite` | 5.4.21 | 开发服务器与生产打包 |
| `@vitejs/plugin-react` | 4.7.0 | React JSX 转换 / Fast Refresh |
| `typescript` | 5.9.3 | 类型检查（`tsc --noEmit`） |
| `@types/react` | 18.3.33 | React 类型 |
| `@types/react-dom` | 18.3.7 | React DOM 类型 |

其余包（Babel 链、esbuild、rollup 及各平台可选二进制、postcss、browserslist 等）属于上述构建工具的传递依赖；完整清单与锁定版本见 `docs/npm-packages.txt` 与 `frontend/package-lock.json`。**生产运行不安装这些包。**

## 3. 离线资产

| 路径 | 内容 | 大小（约） |
| --- | --- | --- |
| `vendor/wheels-win/` | 27 个 wheels：CPython 3.11 Windows amd64 的运行时 + 测试全部依赖 | 9.9 MB |
| `vendor/wheels-linux/` | 27 个 wheels：CPython 3.11 manylinux2014 x86_64 的运行时 + 测试全部依赖 | 10.7 MB |
| `vendor/npm-cache/` | npm 离线缓存（解包目录，**不入库**；由 `tar -xzf vendor/npm-cache.tar.gz -C vendor` 得到） | 20.0 MB |
| `vendor/npm-cache.tar.gz` | 同一 npm 缓存的压缩归档（入库；避免 Windows 自带解压工具的长路径限制，先 `tar -xzf vendor/npm-cache.tar.gz -C vendor`） | 17.8 MB |
| `frontend/dist/` | 已构建静态资源（`index.html`、哈希化 CSS/JS/favicon）；**不入库**，由 `npm run build` 生成 | < 0.5 MB |

- 校验和清单：`vendor/SHA256SUMS.txt`（54 个 wheels + npm 缓存 tar.gz，共 55 条；`frontend/dist` 为构建产物，不再列入）。
- 运行时安装**不需要** npm cache 或 node_modules。
- 构建机重新构建前端：先解压缓存（若来自发布 zip）`tar -xzf vendor/npm-cache.tar.gz -C vendor`，再执行 `cd frontend && npm ci --offline --cache ../vendor/npm-cache && npm run build`。
- Windows 离线验证：已在全新 venv 执行 `pip install --no-index --find-links vendor/wheels-win -r backend/requirements.lock`，`pip check` 无损坏依赖；Linux wheels 通过 `pip download --platform manylinux2014_x86_64 --python-version 311 --implementation cp --abi cp311 --no-deps -r requirements-dev.lock` 采集（未在 Linux 实机执行，容器/原生 Linux 首次部署时按 DEPLOYMENT 的 smoke test 验证）。
- npm 离线验证：`vendor/npm-cache.tar.gz` 中的缓存可能落后于 `package-lock.json`（例如引入 `@excalidraw/excalidraw` 后缓存缺少 `zustand` 等新包，`npm ci --offline` 会报 `ENOTCACHED`）；遇到该情况请在可联网的构建机执行 `npm ci --cache ../vendor/npm-cache` 重新填充缓存并更新 `vendor/npm-cache.tar.gz` 与校验和。
- Windows 一键入口：`start-traceboard.bat` 调用 `scripts/one-click.ps1`。仅在机器上找不到 64 位 Python 3.11 时，联网下载并校验官方 Python 3.11.9 安装包（SHA256 `5ee42c4eee1e6b4464bb23722f90b45303f79442df63083f05322f1785f5fdde`）；Python 运行时依赖本身始终优先从 `vendor/wheels-win` 离线安装。使用 `-Offline` 可完全禁止下载。

## 4. 不在依赖清单中的东西（有意为之）

- 未使用 Tailwind/UnoCSS、UI 组件库、图表库、状态管理库、日期库、国际化库——样式、状态、日期格式化、图标全部为自写或 React 内置。
- 未使用任何外部字体、CDN 脚本、在线图片、统计/错误上报 SDK。
- 未使用数据库 ORM/迁移框架：SQLite 由 Python 标准库 `sqlite3` 访问。
- 未使用 Node 运行时包于生产环境：FastAPI 直接托管 `frontend/dist`。
- 测试验收使用根工作区现有 `playwright-core@1.49.1` 与系统 Microsoft Edge（仅开发验收，不属于运行时/离线交付依赖；内网生产不需要）。

## 5. 维护指引

1. 修改 Python 依赖后，在联网构建机重新解析并生成新锁文件（推荐用 `uv pip compile` 或 `pip-tools`）；本交付包锁文件以 `pip` 已安装结果与 PyPI 元数据核对生成。
2. 重新采集 wheels：`pip download --only-binary=:all: --no-deps -r backend/requirements.lock -d vendor/wheels-<platform>`；平台/架构不同必须指定 `--platform/--python-version/--implementation/--abi`。
3. 修改前端依赖后执行 `npm install`、`npm run build`，再用 `npm ci --cache ../vendor/npm-cache` 刷新离线缓存。
4. 用 `backend/requirements-dev.lock` 重新跑完整 pytest；用 `node tests/run_e2e.mjs` 重跑浏览器验收并更新 `qa/e2e-report.json` 与截图。

## websockets==16.0（2027-01-02 新增）

- 用途：`uvicorn` 处理 `WS /api/ws/whiteboard` 实时协作（元素 + 鼠标指针）所需的 WebSocket 协议实现。缺失时 uvicorn 对 WS 升级返回 404，实时协作完全不可用。
- 离线 wheel：`vendor/wheels-win/websockets-16.0-cp311-cp311-win_amd64.whl`、`vendor/wheels-linux/websockets-16.0-cp311-cp311-manylinux1_x86_64.manylinux_2_28_x86_64.manylinux_2_5_x86_64.whl`（Python 3.11）；校验和见 `vendor/SHA256SUMS.txt`。
