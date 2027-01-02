# 离线与内网部署指南

> 本文所有“离线”指**不访问公网**。浏览器只需访问 Traceboard 的内网地址；Traceboard 后端只需访问贵司的 PingCode API 内网/专网地址。

## 1. 交付包已经包含什么

| 路径 | 内容 | 内网部署是否需要 |
| --- | --- | --- |
| `frontend/dist/` | 已构建的 Vite 静态产物（HTML/JS/CSS/favicon） | 是，后端直接托管。**仓库不入库**：由 `cd frontend && npm ci && npm run build` 生成，或直接使用离线发布 zip 内的预构建产物 |
| `backend/requirements.lock` | 22 个运行依赖精确版本 | 是 |
| `vendor/wheels-linux/` | Linux x86_64 / CPython 3.11 全部运行时+测试 wheels | Linux 原生/Docker.offline 需要 |
| `vendor/wheels-win/` | Windows amd64 / CPython 3.11 全部运行时+测试 wheels | Windows 原生需要 |
| `vendor/npm-cache.tar.gz` | npm 离线缓存归档（仓库仅此一份入库；`vendor/npm-cache/` 为解包目录，不入库） | 仅当需要重新构建前端 |
| `frontend/package-lock.json` | 119 条 npm 依赖解析结果 | 仅当重新构建前端 |
| `tests/run_e2e.mjs` + `backend/tests/mock_pingcode.py` | 浏览器验收脚本与模拟 PingCode 服务 | 仅验收 |
| `.env.example`, `Dockerfile*`, `docker-compose.yml`, `deploy/` | 部署模板 | 按部署方式选用 |

**生产运行不需要 Node.js、npm、公网或外部字体/CDN。**

要求：

- Python **3.11**（wheels 为 CPython 3.11 编译）。
- 目标平台：Linux x86_64（glibc ≥ 2.17，`manylinux2014` 轮子）或 Windows x86_64。
- 其他 Python 版本或 CPU 架构：在可联网的构建机运行下述“重新采集 wheels”，或改用 Docker 构建机生成镜像。

## 2. 网络与端口清单

| 源 | 目标 | 端口/协议 | 必需 |
| --- | --- | --- | --- |
| 用户浏览器 | Traceboard | 8000（直连）或 443（Nginx HTTPS） | 是 |
| Traceboard 后端 | PingCode API 根地址 | 443/443 或公司指定的 HTTPS/HTTP | 是 |
| Traceboard 后端 | 公网 | 任意 | **否** |
| 用户浏览器 | 公网/CDN | 任意 | **否**（验收断言零外部请求） |
| 运维/升级 | 内网文件服务器 / Docker registry / 镜像 tar | 任意 | 按发布方式 |

反向代理若启用 HTTPS，请设置 `COOKIE_SECURE=true`，并在浏览器只通过 HTTPS 访问。

## 3. 原生 Windows 部署（已实际验证）

### 3.1 一键安装并启动（推荐）

把发布包解压到可写目录后，双击项目根目录的 `start-traceboard.bat`，或在项目根目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\one-click.ps1
```

脚本会自动完成：

1. 查找 64 位 Python 3.11（PATH、`py -3.11`、常见安装目录与注册表）。
2. 找不到时，下载 python.org 官方 Python 3.11.9 安装包，校验固定 SHA256 后为当前用户静默安装到默认用户目录；不修改 PATH，不需要管理员权限。安装包地址为 `https://www.python.org/ftp/python/3.11.9/python-3.11.9-amd64.exe`。
3. 创建或修复 `backend\.venv`，使用 `vendor\wheels-win` 与 `backend\requirements.lock` 离线安装 22 个运行时依赖，并执行 `pip check` 和导入检查。依赖健康时后续启动自动复用，不重复安装。
4. 启动服务并等待 `/api/health` 返回 200 后打开默认浏览器。默认监听 `0.0.0.0:18080`：启动时打印本机地址与全部局域网 IPv4 地址（`http://<局域网IP>:18080/`），同一局域网的多名成员可直接访问；成员链接在通过 localhost 打开时会自动改用局域网 IP。默认端口被占用且未显式传入 `-Port` 时，自动尝试后续空闲端口。

除“本机完全没有 Python 3.11 时的首次官方安装包下载”外，启动流程不访问公网。常用参数：

| 参数 | 用途 |
| --- | --- |
| `-Port 18081` | 指定端口；端口被占用时直接报错并提示占用进程 |
| `-BindHost 127.0.0.1` | 只监听本机；默认 `0.0.0.0`（局域网可访问）。局域网访问被防火墙拦截时，脚本会打印放行命令：`New-NetFirewallRule -DisplayName 'Traceboard 18080' -Direction Inbound -Protocol TCP -LocalPort 18080 -Action Allow` |
| `-Python "C:\Python311\python.exe"` | 指定要使用的 Python 3.11 解释器 |
| `-Offline` | 禁止任何下载；要求本机已安装 Python 3.11 且离线 wheel 完整 |
| `-NoAutoInstallPython` | 缺少 Python 时只报错，不自动下载 |
| `-NoBrowser` | 不自动打开浏览器，仅打印地址 |

脚本失败时窗口会暂停并保留错误信息；按提示处理后重新双击即可。一键脚本只是封装 `scripts\setup-offline.ps1` 与 `scripts\run.ps1`，生产环境仍建议阅读下面的分步配置并显式设置密钥与 `ALLOW_DEMO=false`。

### 3.2 分步配置与生产参数

1. 把离线发布 zip `traceboard-1.0.0-offline.zip` 复制到内网主机（校验同目录 `.sha256`），解压到较短路径（如 `D:\apps\traceboard`）。压缩包不包含 `node_modules`、`.venv`、本地数据库；包含预构建前端、离线 wheels、npm 缓存 tar.gz、源码与文档。解压后在 PowerShell 执行 `Get-FileHash .\traceboard-1.0.0-offline.zip -Algorithm SHA256` 对照 `.sha256`。
2. 准备 64 位 Python 3.11（加入 PATH、使用 `py -3.11` 或让安装脚本自动处理）。不需要 Node.js。
3. 在项目根目录执行：

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/setup-offline.ps1
   ```

   脚本创建 `backend/.venv`，用 `--no-index --find-links vendor/wheels-win` 安装 `requirements.lock`，再执行 `pip check`。本机已有 Python 3.11 时全程不需要网络；加 `-Offline` 可强制禁止联网。

4. 配置生产环境变量（PowerShell 示例；正式环境建议用服务管理器/环境变量文件）：

   ```powershell
   $env:APP_SECRET_KEY = "请替换为至少 32 字节的随机字符串"
   $env:ALLOW_DEMO = "false"
   $env:COOKIE_SECURE = "false"                 # 若经 HTTPS 反向代理请改为 true
   $env:PINGCODE_API_BASE_URL = "https://open.pingcode.com"   # 私有部署填管理员给的地址
   $env:PLAN_TIMEZONE = "Asia/Shanghai"
   powershell -ExecutionPolicy Bypass -File scripts/run.ps1
   ```

   脚本默认监听 `18080`（避免与常见的本机 8000 端口服务冲突；可用 `-Port <端口>` 更改）。浏览器打开 <http://localhost:18080>。

5. 数据默认保存在 `<项目>\data`（使用 `SCRUM_VIEW_DATA_DIR` 可修改）。确保运行用户对数据目录有写权限；定期备份 `traceboard.sqlite3*` 与 `.session_secret`（若未显式设置 `APP_SECRET_KEY`）。
6. 生产取消演示入口：将 `ALLOW_DEMO=false`。若需要演示/培训，可在内网隔离的测试实例单独开放。
7. 首次打开首页只有 **Scrum Master** 入口：填入只读 PAT、校验权限，并配置默认团队的产品/研发项目/交付项目、工作项类型与交付关系来源后保存并同步。Scrum Master 登录后到顶部「团队」(`/teams`) 选择进入或 **配置数据源**，也可继续创建多个团队；每个团队的令牌、产品/项目映射、工作项类型、规划标准、交付关系来源、缓存、交付本地兼容关联与白板相互隔离。数据源中的交付关系来源可选：默认 `RND 特性关联`（读取 PingCode 标准「关联」）、`子工作项`（父子关系）、`本地手工关联`（兼容）。旧团队升级时如已有本地关联会自动补为本地模式以避免数据消失；新团队默认使用 PingCode 标准关联。进入某个团队的数据源设置页后，顶部会显示当前团队，右侧「连接信息」可单独更新该团队令牌；新团队需要独立选择项目并同步，不会继承其他团队的关联。团队成员不经过首页、也看不到团队选择，直接访问 `/board/<团队名称>` 即可匿名只读该团队看板。
8. PAT 的“项目/产品数据读取”和 PingCode 的“个人身份读取（`access_token`）”是不同权限：`/v2/myself` 缺少身份权限时返回 403，不能单独用于首次登录或首次配置。此类数据令牌可由已登录的 Scrum Master 在团队「数据源与设置」中绑定；绑定后端即使用当前 SM 会话确认身份，并允许该令牌后续登录进入对应团队。若没有可用的旧 SM 令牌，请在 PingCode 创建 PAT 时补选个人身份/账号信息读取权限。
### 账号登录（LDAP / AD 域账号 + 本地应急管理员）

管理操作（建团队、配置数据源、令牌、映射、同步、白板等）现在支持账号登录；团队成员仍然匿名访问 `/board/<团队名>` 与 `/whiteboard`，无需账号。

- **本地应急管理员**：首次启动自动创建（用户名 `TRACEBOARD_ADMIN_USERNAME`，默认 `admin`）。设置 `TRACEBOARD_ADMIN_PASSWORD` 时用该密码；未设置时会生成随机初始密码并写入 `<数据目录>/admin-initial-password.txt`（请登录后妥善保管或设置环境变量重置）。本地管理员是平台管理员，可管理全部团队，用于 LDAP 故障或首次配置兜底。
- **LDAP / AD 登录**：设置以下环境变量后，登录页的「账号登录」会先校验本地账号，未命中则用域账号认证；首次登录自动在本地 `users` 表建档（`source=ldap`）。支持 AD / OpenLDAP 的服务账号搜索绑定，或直接用 UPN/DN 模板绑定：

| 环境变量 | 说明 |
| --- | --- |
| `LDAP_SERVER_URL` | 必填，如 `ldaps://dc.corp.local:636`（也支持 `ldap://host:389` 配合 `LDAP_START_TLS=1`） |
| `LDAP_BASE_DN` | 搜索根，如 `DC=corp,DC=local`（服务账号模式必填） |
| `LDAP_BIND_DN` / `LDAP_BIND_PASSWORD` | 可选：只读服务账号，用于搜索用户 DN 后再用用户密码二次绑定验证；不填时改用 DNS 模板直连 |
| `LDAP_USER_DN_TEMPLATE` | 无服务账号时使用，如 `{username}@corp.local` 或 `CN={username},OU=Users,DC=corp,DC=local` |
| `LDAP_USER_FILTER` | 默认 `(|(sAMAccountName={username})(userPrincipalName={username}))`；`{username}` 会被自动转义 |
| `LDAP_USERNAME_ATTR` / `LDAP_DISPLAY_NAME_ATTR` / `LDAP_EMAIL_ATTR` | 可选映射，默认 `sAMAccountName` / `displayName` / `mail` |
| `LDAP_EXTERNAL_ID_ATTR` | 可选稳定唯一 ID 属性（如 `objectGUID`，字节值会转 hex）；默认用用户 DN |
| `LDAP_REQUIRED_GROUP_DN` | 可选：只允许属于该 AD 组的账号登录（检查 `memberOf`） |
| `LDAP_TLS_VERIFY` / `LDAP_CA_CERT` | 默认校验服务端证书（`true`）；自签证书可指定 CA 文件，或临时设 `LDAP_TLS_VERIFY=false` |
| `LDAP_START_TLS` | `ldap://` 场景下启用 StartTLS，默认 `false` |
| `LDAP_CONNECT_TIMEOUT_SECONDS` | 连接/接收超时，默认 `6` |

- **数据源令牌与账号分离**：账号登录只确认「谁在管理」；每个团队的 PingCode 数据读取令牌仍单独保存、单独校验。账号用户新建团队时初始没有令牌，进入「数据源与设置」后页面会提示，并直接提供「更新本团队令牌」表单填写该团队自己的 PingCode PAT 后即可加载目录并同步。旧团队创建者会在升级启动时自动映射为 `pingcode` 来源用户并保留 owner 成员关系；登录的本地/LDAP 平台管理员可直接管理全部历史团队。
- **LDAP 故障排查**：登录返回 `503 LDAP_UNAVAILABLE` 表示服务地址不可达、证书校验失败或服务账号绑定失败；返回 `401 INVALID_CREDENTIALS` 表示用户名/密码错误、账号被禁用或不在 `LDAP_REQUIRED_GROUP_DN` 允许的组内。可先用本地管理员登录确认服务本身正常。

9. 计划看板默认周期按准备规则选择：真实团队在当前季度结束前 30 天内默认下一季度（例如 2026 年 12 月进入 2027-Q1），其他时间默认当前季度；可在页面周期选择器手动切换。交付项目的迭代从 `GET /v2/pjm/sprints` 同步，不需要手动输入每日工时/每周工作天数；Sprint 容量固定按迭代起止日期内的周一至周五 × 8h 自动计算。季度/ Sprint 检查会提示用户故事/任务未设置迭代、与期望迭代不一致或没有匹配迭代窗口，并给出期望迭代及窗口日期。升级后重新同步一次团队数据以填充迭代缓存。

> 若未设置 `APP_SECRET_KEY`，服务会在数据目录生成 `.session_secret`，重启后会话和共享工作区令牌仍可用。但生产必须通过环境变量设置并妥善保护密钥，避免数据目录泄露导致会话与共享 PAT 风险。

## 4. 原生 Linux 部署

以下以 `/opt/traceboard` 与专用用户 `traceboard` 为例（需 root 权限执行安装）：

```bash
sudo useradd --system --home-dir /opt/traceboard --shell /usr/sbin/nologin traceboard
sudo mkdir -p /opt/traceboard /var/lib/traceboard
# 将发布包中的 backend/ frontend/dist/ vendor/ scripts/ 放到 /opt/traceboard
sudo cp -r backend frontend/dist vendor scripts /opt/traceboard/
sudo chown -R traceboard:traceboard /opt/traceboard /var/lib/traceboard

# 内网离线创建 venv 并安装 wheels（需要系统中已有 Python 3.11）
cd /opt/traceboard
sudo -u traceboard bash scripts/setup-offline.sh
```

创建 `/etc/traceboard.env`（权限 `640`，属主 root:traceboard）：

```ini
APP_SECRET_KEY=请替换为随机长字符串
ALLOW_DEMO=false
COOKIE_SECURE=true
PINGCODE_API_BASE_URL=https://open.pingcode.com
PLAN_TIMEZONE=Asia/Shanghai
SESSION_TTL_HOURS=12
CATALOG_CACHE_SECONDS=300
PINGCODE_TIMEOUT_SECONDS=30
PINGCODE_MAX_RETRIES=4
```

安装 systemd 单元（模板见 `deploy/traceboard.service.example`）：

```bash
sudo cp deploy/traceboard.service.example /etc/systemd/system/traceboard.service
# 按实际路径/用户调整 EnvironmentFile、ExecStart 等
sudo systemctl daemon-reload
sudo systemctl enable --now traceboard
sudo systemctl status traceboard --no-pager
```

Linux 原生脚本默认监听 `0.0.0.0:8000`；systemd 模板默认监听 `127.0.0.1:8000`（配合 Nginx 暴露）。Windows 的 PowerShell 脚本默认端口为 `18080`。如需改端口，使用 `PORT=xxxx`（bash）、`-Port xxxx`（PowerShell）或调整 systemd 的 `--port`。

离线 smoke test：

```bash
.venv/bin/python -m pip check
SCRUM_VIEW_FRONTEND_DIST=/opt/traceboard/frontend/dist \
SCRUM_VIEW_DATA_DIR=/tmp/traceboard-smoke \
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 &
curl -fsS http://127.0.0.1:8000/api/health
curl -fsSI http://127.0.0.1:8000/ | head
```

## 5. Nginx 反向代理（HTTPS）

示例见 `deploy/nginx.conf.example`。要点：

- 将 `proxy_pass` 指到 Traceboard（如 `http://127.0.0.1:8000`）。
- 保留 `Host`、`X-Forwarded-For`、`X-Forwarded-Proto`；代理读超时建议 ≥ 180 秒（大项目首次同步）。
- Traceboard 不需要也不设置 `X-Forwarded-Proto` 来推断 Cookie Secure：请显式将 `COOKIE_SECURE=true`。
- 应用自身的 CSP 只允许同源资源，因此不要在 HTML 里注入外部脚本；若需要监控探针，放在 Nginx 层。

## 6. Docker 部署

### 6.1 在可联网构建机制作镜像（推荐，最稳）

```bash
cd pingcodeX
docker build -f Dockerfile -t traceboard:1.0.0 .
docker save traceboard:1.0.0 | gzip > traceboard-1.0.0.tar.gz
```

将 `traceboard-1.0.0.tar.gz` 通过内网文件摆渡到 Docker 主机：

```bash
gunzip -c traceboard-1.0.0.tar.gz | docker load
cp .env.example .env    # 修改 APP_SECRET_KEY / ALLOW_DEMO / PINGCODE_API_BASE_URL 等
docker run -d --name traceboard --restart unless-stopped \
  --env-file .env -p 8080:8000 -v traceboard-data:/data traceboard:1.0.0
curl -fsS http://127.0.0.1:8080/api/health
```

或使用 `docker compose up -d --build`（compose 会使用 `Dockerfile.offline`）。

### 6.2 在完全离线的 Docker 主机构建（需预载基础镜像）

```bash
# 将 python:3.11-slim-bookworm 的基础镜像通过 docker save/load 导入内网
docker load -i python-3.11-slim-bookworm.tar
docker build -f Dockerfile.offline -t traceboard:1.0.0 .
```

`Dockerfile.offline` 的关键点：

- 基础镜像 `python:3.11-slim-bookworm`（glibc ≥ 2.36，兼容 manylinux2014 wheels）；
- 只从 `vendor/wheels-linux` 以 `--no-index` 安装；
- 复制已构建的 `frontend/dist`，不需要 Node（注意 `dist` 不入库：构建镜像前需先执行 `cd frontend && npm ci && npm run build`，或从离线发布 zip 中取 `frontend/dist`）；
- 以非 root 用户 `appuser`（uid 10001）运行；数据卷 `/data`；
- 构建阶段**不会**访问 PyPI/npm。

> 当前交付环境的 Docker CLI 无法连接可用守护进程（`docker info` 异常退出），因此本次没有在本机实际运行 `docker build`/`docker run`；原生 Windows 与 HTTP 生产构建路径已实际验证。Dockerfile 的依赖锁、基础镜像与文件路径已按上述说明编写；首次使用前请在目标环境执行 `docker build`/`docker run` 并检查健康检查日志。

### 6.3 数据卷与备份

- 命名卷 `traceboard-data` 或绑定挂载目录里包含 `traceboard.sqlite3`（WAL 模式会伴随 `-wal`、`-shm` 文件）和（如未显式给 `APP_SECRET_KEY`）.session_secret。
- 备份建议在低峰执行 SQLite 在线备份：

  ```bash
  docker exec traceboard python -c "import sqlite3; s=sqlite3.connect('/data/traceboard.sqlite3'); d=sqlite3.connect('/data/backup.sqlite3'); s.backup(d); d.close(); s.close()"
  docker cp traceboard:/data/backup.sqlite3 ./traceboard-backup.sqlite3
  ```

- 升级时先备份；替换镜像 tag/代码后重启即可，SQLite 表结构由 `CREATE TABLE IF NOT EXISTS` 初始化，当前版本无破坏性迁移。

## 7. 更新依赖 / 其他平台采集 wheels

本包预置的 wheels 仅覆盖 CPython 3.11 / x86_64。若目标环境不同：

```bash
# 在可联网、与目标 Python/架构一致的构建机
python -m pip download --only-binary=:all: --no-deps \
  -r backend/requirements.lock -d vendor/wheels-linux
# 开发/测试依赖用 requirements-dev.lock；Windows 直接在 Windows 上同法下载
```

- 更新 npm 依赖：

  ```bash
  cd frontend
  npm install --no-audit --no-fund
  npm ci --cache ../vendor/npm-cache
  npm run build
  ```

  内网没有 Node 时无需执行：直接使用随包更新的 `frontend/dist`。若使用发布 zip 且需要重装 npm 缓存，先执行 `tar -xzf vendor/npm-cache.tar.gz -C vendor`。
- 本交付包对应版本：Python 3.11.0（开发机）；Node 18.15.0 / npm 9.5.0（仅构建用）；Vite 5.4.21；React 18.3.1；FastAPI 0.168.5；httpx 0.29.0。详见 [DEPENDENCIES.md](DEPENDENCIES.md)。

## 8. 生产检查清单

- [ ] 已设置随机 `APP_SECRET_KEY`，未使用示例值。
- [ ] 生产 `ALLOW_DEMO=false`（不需要演示工作区时）。
- [ ] TLS 由 Nginx/网关终止，`COOKIE_SECURE=true`，浏览器只走 HTTPS。
- [ ] Traceboard 到 PingCode API 在内网/专网可达；服务器不需要公网出口。
- [ ] 数据目录可写、磁盘有余量并已纳入备份。
- [ ] 防火墙只允许内网用户访问 Traceboard 与管理员访问 PingCode API。
- [ ] 首次登录后已选择产品、承载特性的研发项目与交付项目，并确认工作项类型；已同步成功。
- [ ] 团队已在自己 PingCode 权限范围内建立跨项目关联；看板不再出现误报/漏报。
- [ ] 已确定同步责任人（规划会前点击“刷新数据”）与令牌过期后的轮换流程。
- [ ] 已阅读 [RULES.md](RULES.md) 中的单位、日期口径与边界。
- [ ] 升级/重启后再次执行 `GET /api/health` 与浏览器验收检查。

## 9. 排障速查

| 现象 | 排查 |
| --- | --- |
| 登录后立即报 `PINGCODE_UNAUTHORIZED` | 看报错里写明的是「令牌无效/过期（上游 code 如 100026）」还是缺失某项权限；过期被重置就在 PingCode 重新生成并登录，权限不足则按报错提示的权限名称（如「项目读取」「产品管理读取」「工作项类型读取」）在令牌里补勾 |
| 点某个团队「配置数据源」后报 401/目录加载失败 | 该团队自己保存的旧令牌可能已过期：团队创建者用有效令牌登录后再点「配置数据源」会自动改用当前有效令牌并写回团队凭据；若仍失败，可在设置页错误提示下方直接「更新本团队令牌」 |
| 登录后报 `PINGCODE_UNREACHABLE`/`PINGCODE_TIMEOUT` | 后端到 API 根地址网络不可达、证书/代理问题；确认根地址是否需要包含公司网关路径 |
| 登录后报 `INVALID_API_ROOT` | 根地址应只填根（可带路径前缀，不要带 `/v2`、查询参数或用户名密码） |
| 看板提示 `SYNC_REQUIRED` / `需要同步` | 已保存配置但尚未同步，或上次保存配置后同步失败；点击“立即同步”，失败时按 Toast 错误处理 |
| 设置保存后报错 | 先点“刷新目录”，再检查产品、研发项目/交付项目与特性/故事/任务类型是否仍存在；研发项目不能作为交付项目 |
| 保存设置后看板所有内容消失 | 检查是否刷新了项目目录后未重新保存配置，或同步失败（缓存仍是旧配置）；重新保存并同步 |
| UI 出现空白/资源 404 | 确认 `frontend/dist/index.html` 存在且由 FastAPI 托管；反代不要改写 `/assets`；查看后端访问日志 |
| 登录会话丢失 | `APP_SECRET_KEY` 是否变化、数据目录是否被清空/更换；检查浏览器 Cookie 是否被拦截、是否跨 HTTP/HTTPS |
| 大项目同步返回 429 | 等待几分钟再试；减少交付项目范围；必要时请 PingCode 管理员调整私有部署配额；客户端已有退避重试 |
| 启动报 `[Errno 13]` / “以一种访问权限不允许的方式做了一个访问套接字的尝试” | 在 Windows 上通常是端口已被其它程序占用（而非防火墙问题）。运行 `Get-NetTCPConnection -LocalPort 8000 -State Listen` 查看占用进程；不要盲目结束它，改用 `scripts\run.ps1 -Port 18080`（已是默认值）或其它空闲端口 |
| Docker 构建拉不到基础镜像 | 在内网先 `docker load` 基础镜像，使用 `Dockerfile.offline` 或直接导入预构建镜像 tar |

日志输出到进程标准输出/错误（uvicorn）。Traceboard 不记录 PAT、Authorization Header 或含令牌的请求体。

### 注册、角色与令牌库（2027-01-02 起）

- **自助注册**：首页「注册」创建账号并选择角色（Scrum Master / 成员），注册即用；登录/注册接口按来源 IP 限速。
- **PingCode 令牌登录入口已下线**：升级后首次启动会把历史 PAT 建立的团队所有者迁移为本地密码账号，随机初始密码追加写入 `data/legacy-account-passwords.txt`（请通知本人登录后立即修改）。
- **令牌库**：Scrum Master 在「账号与令牌」绑定令牌（记录有效期与权限探测）；更新令牌会同步替换所有引用它的团队凭据，无需逐团队更新。

### 实时协作依赖（2027-01-02 起，重要）

- **必须安装 `websockets`**：`uvicorn>=0.30` 不再默认包含 WebSocket 协议实现，`requirements.txt` / `requirements.lock` 已固定 `websockets==16.0`，离线 wheel 在 `vendor/wheels-win` 与 `vendor/wheels-linux`。若升级后白板"必须手动刷新、看不到协作者鼠标"，先确认后端日志无 `No supported WebSocket library detected`；对现存 venv 执行 `pip install --no-index --find-links vendor/wheels-win websockets==16.0`（Linux 用 wheels-linux）后重启后端。
- **启动入口**：根路径 `/` 直接是登录页，页签内可注册（Scrum Master / 成员）；不再有角色选择页、PingCode 令牌向导与 demo 入口。
