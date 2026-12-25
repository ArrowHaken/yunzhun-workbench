# 云准工作台

这份代码是**可以运行的需求说明**。保留现有操作和业务判断，逐步把内存与文件存储替换为正式服务。交接基线：2026-12-25，隔离版 `a1c733e6995e`。仓库是清理后的开发副本，不是服务器镜像，也不是可直接上线的成品。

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

**先测这一条：** 销售代填一份登记，客户确认两次。销售待转单列表应移除该登记；实验端只出现一单，新单未发计划前没有文库编号。接库后再验服务重启不丢单。已有可执行用例：[feedback-flow.test.mjs](tests/feedback-flow.test.mjs)。本地示例的客户 ID、已有账目和线上不同，不要照搬线上客户编号或签署链接。

### 可选：PDF 解析与照片读数

在独立的 Python 3.12 环境安装。以下以 macOS 或 Linux 为例。只运行单元测试时至少保证 `python3` 在 PATH 中；浏览器相关用例需要 Chrome，非默认路径可设置 `CHROME`。邮件与识别依赖本身不会启动邮箱监听。

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r demo/mail-requirements.txt -r demo/count-requirements.txt
export YZ_MAIL_PYTHON="$PWD/.venv/bin/python"
export YZ_COUNT_PYTHON="$PWD/.venv/bin/python"
npm start
```

### 回归检查

在同一环境运行。脚本自行创建隔离实例，不依赖已启动的预览。以下为交接时核验的范围，不代表所有历史浏览器用例或生产环境已通过。

```sh
npm test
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
