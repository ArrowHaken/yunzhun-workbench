# 云准工作台（正式生产仓）

本仓库统一承载云准生信 OA 正式环境的 **3 个已发布 Artifact 应用**、前端各业务模块以及 PostgreSQL 16 生产宿主后端。所有功能演进与问题修复统一通过 **Pull Request (PR)** 合入 `main` 分支，由 GitHub Actions 自动执行全套回归测试与 PostgreSQL 换库验收测试。

## 线上三大应用与代码目录映射

生产后端由 `server/index.mjs` 单进程三端口统一承载，共享同一个 PostgreSQL 16 数据库（`yz` schema）：

| 线上应用名称 | Artifact ID | 本地监听端口 | 对应前端 / 领域代码目录 |
| --- | --- | --- | --- |
| **云准工作台**（内部员工总入口） | `yunzhun-workbench` | `127.0.0.1:18910` | 外壳：`yunzhun-console/`；实验台：`yunzhun-light-oa/`；内勤与销售：`yunzhun-staff-desk/`；共享云表：`yunzhun-gridsheet/`；Index 台账：`yunzhun-index-ledger/`；外送表：`yunzhun-outsource/`；管理后台：`server/admin-ui.mjs` |
| **云准实验拍照**（实验室手机独立端） | `yunzhun-lab-photos` | `127.0.0.1:18911` | `yunzhun-light-oa/photos.html`、`demo/photos.mjs`、配对鉴权 `server/auth.mjs` |
| **云准客户页**（外部客户免登录独立端） | `yunzhun-portal` | `127.0.0.1:18912` | `yunzhun-customer-view/`、签署与查单逻辑 `demo/project-confirmation.mjs`、`demo/reports.mjs` |

### 生产后端与运维目录

- `server/migrations/`：PostgreSQL 16 关系表结构、乐观锁版本锚点、整数分财务账本、系统准入设置与安全审计表。服务启动按顺序执行 `001` 和 `002`；后者仅允许已启用的实验主管审核同账号提交的评级，保留双方真实账号。
- `server/db.mjs` / `server/files.mjs` / `server/repository.mjs`：数据库连接池、原子 `fsync` 私有原件仓及领域双向持久化。
- `server/auth.mjs` / `server/admin-ui.mjs`：CatsCo `/_gateway/me` 身份核验、角色权限（`超管 / 内勤 / 销售 / 实验员 / 实验主管`）、测试期免审批网页开关与实验室手机 6 位配对码鉴权。
- `server/index.mjs`：单进程三端口生产 HTTP 宿主（严格遵循事务 `COMMIT` 成功后延迟发送 HTTP 响应）。
- `ops/`：`systemd` 服务与定时热备单元、端口健康伴随巡检 `watch-port-health.mjs`、环境变量模板 `env.example` 及生产一键更新脚本 `deploy.sh`。
- `tests/pg-production-handoff.test.mjs`：真实 PostgreSQL 6 大换库场景 + 权限隔离 + 双票核算 + `pg_dump/pg_restore` 空库灾备恢复集成验收测试。

## PR 协作与上线流程

1. **本地开发与自测**：从最新 `main` 切出功能分支（如 `git checkout -b feat/xxx`），本地可通过 `npm start` 启动隔离预览（无需本地装库），提交前执行 `npm run smoke && npm test`。
2. **发起 PR 与自动验收**：推送分支并在 GitHub 发起向 `main` 的 Pull Request；GitHub Actions（`.github/workflows/ci.yml`）会自动拉起 Node 24 + PostgreSQL 16 容器跑完 280+ 项单元与数据库集成验收测试。
3. **合并与生产部署**：PR 审阅通过并合入 `main` 后，在目标生产服务器执行：
   ```sh
   sudo /srv/yunzhun-workbench/app/ops/deploy.sh
   ```
   脚本会自动拉取最新 `main`、按需更新依赖、平滑重启服务并校验 `18910 / 18911 / 18912` 三个端口健康状态。

---

## 本地隔离预览与交接基线说明（原版文档）

这份代码同时保留**本地免数据库隔离预览能力**（`npm start`）。交接基线：2026-12-29，隔离版 `6ee90d933b6f`。

| 先看什么 | 用途 |
| --- | --- |
| [数据库接入交接书](docs/database-handoff.md)　[Word 版](docs/database-handoff.docx) | 业务关系、权限、金额口径、待确认事项和换库验收。 |
| [接口、字段和代码索引](docs/api-map.md) | 查接口路径、ID 对应关系、并发与重复请求、存储位置和测试文件。 |
| [工作台](https://artifact.catsco.cc/yunzhun-console/)　[手机拍照](https://artifact.catsco.cc/yunzhun-photos/)　[云表库检](https://artifact.catsco.cc/yunzhun-console/#/gridsheet/qc) | 看交互。主站与预览站共用隔离数据，勿用真实客户资料或批量写入。 |
| [客户整单清单](https://artifact.catsco.cc/yunzhun-lianche/client/) | 32 步验收口径，页面中的工作台链接指向线上。开发联调请在本地新单操作，自行记录新生成的编号。 |

## 本机启动

使用 Node.js 24 和 npm，进入仓库根目录。基础走查不需要服务器密码或数据库连接。

```sh
npm ci --ignore-scripts
npm run smoke
npm start
```

在浏览器访问 [本机工作台](http://127.0.0.1:8741/console/#/lab-oa)。只监听本机，端口占用时可用 `PORT=8742 npm start`。不要使用 `localhost` 替换 `127.0.0.1`。停止进程会清空本次填入的记录。不要代理到公网。

本地 `npm start` 自带 [8 张可操作的分阶段订单](docs/acceptance-orders.md)，仅用于隔离验收。从实验工作台或 [评级审核](http://127.0.0.1:8741/lab/review.html) 打开同一审核页，无需另行登录。点击待审行定位到原单记录，可向上查看照片，在同单内逐份审核。缺项留在原单，补齐并确认提交后，只有需要复核的初评才进入审核队列。

[模板管理](http://127.0.0.1:8741/staff/#templates) 提供两张原版空白 Word 单，支持下载、编辑正文、同版式文件替换和恢复原版。用新版本发一张单，再打开更换前的客户链接，两张单应分别保留各自发出时的内容。只使用空白文件，不上传真实客户或签章资料。

销售与客户建单共用四个测序平台全称，历史单保留原始平台、型号。[扩增建库送测](http://127.0.0.1:8741/gridsheet/d/demo) 两张表按文库编号显示只读的上机日期和客户姓名。工作簿 `?view=identity` 的视图为 25/23 列，原始存储和同步仍为 23/21 列。前后端须配套更新，不能将视图列序直接入库。

本机可直接验收的流程，详见 [交接书](docs/database-handoff.md) 和 [接口索引](docs/api-map.md)：

- [Index 台账](http://127.0.0.1:8741/console/#/index-ledger) 不再单列「OA 订单」。从原单打开，只看本单；台账内按诺禾、瑞普基因或海普洛斯 · 华大筛选。未选或旧名称无法识别的文库在「待选公司」。选公司不计已送，改选只影响剩余量，历史批次仍在原公司的「送测流水」中。
- [销售端](http://127.0.0.1:8741/console/#/sales) 只填姓名建临时档，发链接或代填，客户确认后即成单。[内勤](http://127.0.0.1:8741/staff/#customers) 点击「临时客户待补档」，保存并转正后用原专属码仍能看到原订单。
- [总表 → 待回款](http://127.0.0.1:8741/staff/#summary/receivables) 搜索 `YZ-2612-04`。方雅琴的 40,000 元已由禾川科技代收。该公司待转回 39,000 元，登记到账并结清后损耗为 1,000 元。另有 `YZ-2612-03` 可对照已到账的状态。
- [往来档案](http://127.0.0.1:8741/staff/#customers) 只在单位和合作方档案登记税号。同单位的老师共用单位税号；个人客户、新增联系人和临时客户转正均不填税号。收样照片选填，同单可只传一张或不传。
- [总表 → 票款流水](http://127.0.0.1:8741/staff/#summary/flow) 点「开票」拍照或上传测试图。使用下方离线识别环境，核对票面，再选实际客户；从代收流水开结算票则只核对原流水。两种新票均不需要开票合同。识别并不入账，确认后可在明细查看凭证。不要在共享预览上传真实发票。
- [发票导入](http://127.0.0.1:8741/staff/#invoiceImport) 一次选择多份 PDF 或图片，核对识别值后逐张匹配，无需预选票种。销方云准即计实开；直接开给客户同时回填项目，关联原代收款时只计实开。第三方代开只回填项目。每份 PDF 对应一张票，最多 5 页、8 MB。本机预览重启后清空。
- 开票时默认客户单位，可换用其他档案或随开票新增购方单位，不改变项目归属。只录「税则号类别」，例如 `*研发和技术服务*测试服务费` 选「研发和技术服务」，无需再填票面项目或合作方单据号。常用列表之外的类别选「其他」后填写原文。总表的实际业务仍取签认服务。
- [总表](http://127.0.0.1:8741/staff/#summary) 统一「记回款」，超额部分留在同一客户名下。例如应收 5,000 元、收款 8,000 元，可用余额为 3,000 元；后续签单 2,000 元后，可用余额剩 1,000 元，到账总额不变。

**先测这一条：** 销售代填一份登记，客户确认两次。销售待转单列表应移除该登记；实验端只出现一单，新单未发计划前没有文库编号。接库后再验服务重启不丢单。已有可执行用例：[feedback-flow.test.mjs](tests/feedback-flow.test.mjs)。本地示例的客户 ID、已有账目和线上不同，不要照搬线上客户编号或签署链接。

### 可选：发票识别、PDF 解析与照片读数

在独立的 Python 3.12 环境安装。以下以 macOS 或 Linux 为例。只运行单元测试时至少保证 `python3` 在 PATH 中；浏览器相关用例需要 Chrome，非默认路径可设置 `CHROME`。邮件与识别依赖本身不会启动邮箱监听。

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r demo/mail-requirements.txt -r demo/count-requirements.txt
export YZ_MAIL_PYTHON="$PWD/.venv/bin/python"
export YZ_INVOICE_PYTHON="$PWD/.venv/bin/python"
export YZ_COUNT_PYTHON="$PWD/.venv/bin/python"
npm start
```

### 回归检查

在同一环境运行。脚本自行创建隔离实例，不依赖已启动的预览。以下为交接时核验的范围，不代表所有历史浏览器用例或生产环境已通过。

```sh
npm test
node tests/sales-temp-browser.mjs
node tests/staff-directory-browser.mjs
node tests/collection-invoice-browser.mjs
node tests/invoice-photo-browser.mjs
node tests/invoice-import-browser.mjs
YZ_INVOICE_PDF_TEST=1 node --test tests/invoice-pdf.test.mjs  # 生成虚构 PDF 还需 reportlab；扫描件测试可设置 YZ_INVOICE_TEST_FONT 为中文字体路径
node tests/invoice-reader-browser.mjs  # 真实离线识别，需安装上述照片识别依赖
node tests/preview-lists-browser.mjs
node tests/forms-browser.mjs
node tests/demul-browser.mjs
npm run test:orders
node tests/customer-sign-browser.mjs
npm run test:qc-sheet
npm run test:archive
npm run test:archive-pdf
npm run test:payouts
```

## 目录与边界

- `tests/preview.mjs` 是本地预览的实际入口。`demo/` 同时包含可复用业务逻辑与仅用于隔离演示的网关、样例和适配器，不可整体部署到生产。
- `yunzhun-*` 是工作台各模块，`reference-ui/` 是预览读取的配套静态资源，含云表编译产物。修改云表适配优先看 `yunzhun-gridsheet/dist/yz-adapter.js`。`shared-register.mjs` 负责独立台账和外送记录的版本校验。
- 本仓库不带服务器原宿主、原始供应商目录、私有邮件、客户文件、真实签章和照片、数据库、部署令牌或运行时快照。Index 保留表头，供应商列表的 126 行为虚构占位，不能导入生产。不要从服务器复制整个目录补齐依赖。
- `demo/workspace.mjs`、`demo/gateway.mjs`、`demo/photo-app.mjs` 和 `yunzhun-gridsheet/server/index.mjs` 是集成参考，依赖宿主提供的配置、资源或模块，不能单独启动。演示切换身份、样例时钟、测试签章和历史数据生成器均不得用于生产。
- 正式凭据由负责人单独交付。不要在代码、配置样例、Issue、提交记录或测试截图中粘贴真实凭据、客户链接或原件。仓库权限和服务器权限分开申请。
