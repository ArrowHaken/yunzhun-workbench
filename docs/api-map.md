# 接口、字段和代码索引

[仓库首页](../README.md) · [数据库接入交接书](database-handoff.md) · [一单从登记到签认的可执行用例](../tests/feedback-flow.test.mjs)

本文记录交接版的**现有调用方式**，不是要求按 JSON 原样建表，也不代表正式服务已经上线。路径均相对本机 `npm start`。先用测试里的请求走通，再把读写接入独立测试库。不要在共享站点回放测试写入。

## 1. 从页面找到服务

| 界面 | 本地路径前缀 | 隔离站 `frameId` | 首先看这里 |
| --- | --- | --- | --- |
| 内勤 | `/staff` | `staff-desk` | [客户字典](../demo/directory.mjs)、[业务路由](../yunzhun-staff-desk/bridge.mjs)、[财务](../yunzhun-staff-desk/finance.mjs) |
| 销售 | `/sales` | `sales` | [销售页面](../yunzhun-staff-desk/sales.html)、[邀约和转单](../yunzhun-staff-desk/operations.mjs) |
| 客户 | `/customer` | `customer-portal` | [客户页](../yunzhun-customer-view/index.html)、[签署](../demo/project-confirmation.mjs) |
| 实验工作台、手机照片 | `/lab` | `lab-oa-demo` | [订单](../yunzhun-light-oa/order-record.mjs)、[审核](../yunzhun-light-oa/review-policy.mjs)、[照片](../demo/photos.mjs) |
| 云表、库检记录 | `/gridsheet` | `gridsheet-demo` | [工作簿](../demo/host.mjs)、[同步](../demo/sheet-sync.mjs)、[库检档案](../demo/library-archive.mjs) |
| Index 台账 | `/register` | `index-ledger` | [台账页面](../yunzhun-index-ledger/index.html)、[独立目录](../shared-register.mjs) |
| 独立外送表 | `/outsource` | `outsource` | [外送页面](../yunzhun-outsource/index.html)、[记录版本](../shared-register.mjs) |

本地 [preview.mjs](../tests/preview.mjs) 用内存提供完整走查入口。例如 `/sales/api/orders` 在隔离站由 [gateway.mjs](../demo/gateway.mjs) 映射到 `/yunzhun-console/app/sales/api/orders`。`#/...` 是浏览器页签，不能当作接口前缀。不要把隔离网关的角色选择、样例时钟和客户数据生成器接到真实库。

**接入点。** [bridge.mjs](../yunzhun-staff-desk/bridge.mjs) 的 `businessRoutes(host)` 应在身份、请求来源校验之后、旧业务路由之前调用。宿主负责 `readStore`、`writeStore`、`serial`、`createIntake`、`createOrder`、`projectRows`、`signatureContext`、`issueLink` 和 `publicSignUrl` 等。部分调用按同步返回值处理，不能只把 `readStore()` 改为异步函数。建议在事务中重读相关数据，调用已有判断，再按版本写回。单进程排队不能保证多个服务实例不重复写。

**仅供参考的宿主。** [workspace.mjs](../demo/workspace.mjs) 要求隔离环境、`seed.json` 和宿主读写函数；[云表原服务](../yunzhun-gridsheet/server/index.mjs) 的 `auth.mjs`、`documents.mjs`、`yz-sync.mjs` 不在交接包里。[云表保护测试](../tests/grid-guard.test.mjs) 使用替身。本地预览无需这些文件，不能把原服务当作独立部署入口。

## 2. 哪些数据要关联

下面的文件名指原隔离环境的逻辑存储，本机启动不会生成这些业务文件。右栏为接库建议，不是已经存在的数据库约束。

| 数据及现有位置 | 关键字段 | 建议保留的约束 |
| --- | --- | --- |
| 内勤 `store.json`：档案和业务 | `companies`、`groups`、`customers`、`invites`、`intakes`、`orders` | 按实体 ID 关联。客户可无组别，重名不合并；同一登记最多一张主单。追加单保留 `parentOrderId`。 |
| 签认和模板 | `sellerSignatures`、`documentTemplates`、`orders[].sign` | 销售本人签名与公司章分管；保留签发版本和签后快照，不用最新模板覆盖原件。 |
| `records.json`：订单、客户报告、历史提交 | `lab`、`reports`、`submissions` | `lab.ORDERS[].sourceOrderId` 指向 `store.orders[].id`。需要进入实验端的主单只能关联一次；旧数据缺关联先列异常。 |
| `lab`：原始登记、样本、计划和文库 | `ORD[订单ID]`、`SAMPLES[].oid`、`D[样本ID]`、`LOADPLAN`、`LIBRARIES[].sid`、`LD[文库ID]`、`sampleLists` | `oid` 指实验订单，`sid` 指样本。`LIBRARIES[].no` 是文库编号，也是测序编号，不另造第二个编号。编号唯一，撤销后保留。 |
| `books.json` 与供应商目录 | 工作簿 `document`、`payload`、`sync.base`；另有 `registers[dataset]` | 工作簿内容、版本及上次同步基准一起保留。供应商目录不是订单流水，不能用占位数据回填业务。 |
| `library-archive/archive.json` | `reports`、`dispatches`、`mail`，附件按文件 ID 保存 | 外部回件不同于发给客户的质检报告。报告与文库多对多，建议关联表唯一键为报告 ID 加文库 ID，不按外部报告号去重。 |
| 照片和其他原件 | `local-*.jpg/png/webp`、报告附件、签署原件 | 二进制私有存放，记录归属、版本、来源、校验信息和经办人。下载前重新鉴权，备份和恢复要覆盖文件。 |
| 内勤 `store.json`：票款与提成 | `invoiceContracts`、`invoiceDocs`、`payments`、`advances`、`advanceDeductions`、`collectionInvoices`、`collectionTransfers`、`billingAssignments` | 项目票、客户付款、代收结算票和转回分开。改挂保留原客户，结算票与转回按 `paymentId` 指向原款。 |
| 内勤：发票原件 | `invoiceImports`、`invoiceImages` | 待匹配原件按导入 ID 查，已入账按发票 ID 查。识别结果与最终票面分存，原件只存一份。 |
| 审核与历史 | `financeJournal`、`commissionReviews`、`commissionLocks`、`openingBalances`、`financeRevision` | 业务结果与凭据同时提交。已确认明细保留当时的分配、费率和经办人；不能用当前规则重算历史发放。 |

**三个容易传错的 ID：** [实收调整](../demo/sample-edits.mjs) 里的 `sourceId` 表示实收来源；[计划拆份](../demo/run-plan.mjs) 里的 `sourceSampleId` 指原样本；[追加服务候选项](../demo/order-sync.mjs) 的 `serviceSamples[].id` 实际是文库 ID，候选项的 `sourceId` 用于把计划拆份还原到同一来源。不要因为字段叫 `sampleIds` 就直接传 `SAMPLES[].id`。

## 3. 登记、确认和签认

| 操作 | 本地方法与路径 | 关键约定 |
| --- | --- | --- |
| 查档、建档 | `GET /staff/api/ct/list`、`GET /staff/api/companies`、`GET /staff/api/groups`；`POST /staff/api/ct/customer`、`POST /staff/api/ct/customer-review` | 联系人维护 `name`、`companyId` / `company` 和可选组别。个人用 `kind:personal`。客户不填税号；销售和内勤的联系人列表都不返回税号。税号在 `POST /staff/api/companies` 或 `PUT /staff/api/companies/:id` 维护为 `tax`（可暂缺，非空时 15 至 20 位数字或字母），历史候选见 `taxNoOptions`。写入携带 `X-Directory-Revision`；当前传入时校验。转正更新原档，保留客户 ID、专属码和销售来源，不改写历史订单和签认。 |
| 临时客户、补档提醒 | `POST /sales/api/ct/customer`、`GET /staff/api/ct/pending-customers` | 销售提交 `{name,pending:true}`，单位、电话选填。服务端记录 `createdById`，发单时实时核对本人档案，不能只查登录时的名单。客户确认即可成单。内勤按 `pending` 读取有效档案，15 秒轮询及回到页面时刷新；同名按 ID 区分。 |
| 发起邀约 | `GET`、`POST /sales/api/invites` | 按 `salesId + requestId` 识别重试。保留 `inviteId`、`customerId`，报价绑定本次邀约。 |
| 登记 | `POST /customer/api/lookup`；`POST /sales/api/intake` 或 `/customer/api/intake` | 登记按 `authorRole + authorId + requestId` 去重。记录代填人和客户本人，返回的 `id` 是登记 ID。 |
| 客户确认 | `POST /customer/api/intake/confirm` | 请求 `{id}`，返回 `orderId`、`orderNo`。重复确认返回同一单；销售不能代点。 |
| 报价、项目明细、发签 | `POST /sales/api/orders/:业务订单ID/confirm-quote`、同前缀 `service-items`、`sign-link` | 发签传 `orderNo`。核对归属、价格、结果完整性和签章，保存当次发签原文与版本。 |
| 追加或撤销 | `POST /sales/api/orders/:业务订单ID/add-service`、同前缀 `delete` | `kind` 为 `makeup`、`extra` 或 `analysis`。补原约定量只留记录；收费追加指向主单。撤销核验单号和下游引用。 |
| 签名和公司模板 | `GET`、`POST /sales/api/my-signature`；`GET`、`POST /staff/api/templates` | 各自校验 `revision`；销售签名与电话按登录人核对 `sellerId`。 |
| 两张 Word 单据 | `GET /staff/api/templates?download=intake或confirmation&revision=N`，`POST /staff/api/templates` | `forms[key]` 提供母版文件名、可修改段落索引和当前 `paper`。提交 `{key:'paper',revision,value:{key,text}}`，`text` 为可编辑段落数组；可改传 `docx`（同版空白 DOCX 的 base64，最多 350 KB）或 `restore:true`。顶层 `preview:true` 不写入。过期版本返回 409。 |
| 客户签认 | `GET`、`POST /customer/api/project-sign` | 仅对指定签认版本授权。提交 `version`、`signer`、`signature`、`agreed`。不得把签认链接或客户访问凭证写入日志。 |

**第一笔事务怎么验：** 客户确认时锁定登记并重新检查归属。若已有订单，返回原结果；否则创建业务单、更新登记和邀约，同时记下待同步事件。同步实验订单时按 `sourceOrderId` 去重。模拟在转单后、实验端写入前中断，再重试，两个入口都只能有一张单。参考 [转单](../tests/feedback-flow.test.mjs)、[订单联动](../tests/order-sync.test.mjs)、[追加服务](../yunzhun-staff-desk/services.mjs)、[撤销](../tests/order-delete.test.mjs)、[签认](../tests/customer-sign-browser.mjs)。

## 4. 工作台记录、计划和照片

| 操作 | 方法与路径 | 版本和状态 |
| --- | --- | --- |
| 读写记录 | `GET`、`POST /lab/api/state` | 常规保存传 `state`、`baseState`，校验 `baseState.rev`。`edit_samples` 校验 `rev`，不能用普通保存代替审核。 |
| 评级审核（隔离演示） | `GET /lab/api/me`、`POST /lab/api/review-desk` | 隔离工作台和独立页共用 `reviewDesk`，不另登录。只收 `{action:'grade_review',rev,sampleId,grade}`，逐份留痕。四项齐全、已提交、初评需复核才进队列。旧记录缺项在原单补填，不能只凭待审标记或缓存等级审核。 |
| 评级审核（正式宿主） | `GET /app/lab-oa/api/me`、`POST /app/lab-oa/api/state` | 同一审核请求格式，不启用演示身份。`viewer.canReviewGrades` 允许跨账号审核；仅实验主管有 `viewer.canReviewOwnGrades`。写入时重新检查启用状态与角色，以登录账号留痕。 |
| 通知与归档 | `POST /lab/api/order-record` | 核对 `id`、`no`、`revision` 和动作；已读另核通知 ID 和 `noticeRevision`。开工日由首次正式收样提交产生，不能由已读或照片代替。 |
| 销售标记已发报告 | `POST /sales/api/orders/:实验订单ID/report-sent` | 传 `{code}`。已发不等于已读；不要误用上一节的业务订单 ID。 |
| 发布或更正计划 | `POST /sales/api/orders/:实验订单ID/load-plan` | 传 `{code, revision, samples:[{name, execCount}]}`。更正校验前版通知。按计划生成行并分配编号，不因内部重做多计费。 |
| 照片 | `GET /lab/api/photo-needs`；依次 `POST /lab/api/photo`、`photo-link`、`photo-check` | 上传 `{image}` 得到 `file`；关联 `{sid,stage,field,file,previous}`；核对 `{sid,file,version,values}`。收样图 `recvimg` 选填，`due=false`，同单可不传或只传一张，原有附件保持原归属。换图后旧任务不得写回，人工核对值单独保存。 |

编号以 [fields.js 的 `seqRules`](../reference-ui/yunzhun-light-oa/fields.js) 和 [分配器](../demo/lab-rules.mjs) 为准。新主单计划前无号；未匹配规则不能拿订单号占位。并发分配须保护共用流水和 `executionHighWater`，保留已移除样本的原号。参考 [发计划请求](../tests/feedback-flow.mjs)、[编号回归](../tests/library-allocator.test.mjs)、[审核权限](../tests/review-session.test.mjs)、[异步识别和核对](../demo/count-queue.mjs)。

## 5. 云表、Index 和外部库检

| 操作 | 方法与路径 | 关键约定 |
| --- | --- | --- |
| 保存工作簿 | `GET`、`PUT /gridsheet/api/documents/:id/workbook` | 写入带 `payload` 和 `baseRevision`。这是存表，不代表已写回 OA。 |
| 手动同步 | `GET /gridsheet/api/sync/status`；`POST /gridsheet/api/sync` | 传 `documentId` 和 `baseRevision`，当前内建工作簿 ID 是 `demo`。检查 `stats`、`conflicts`、`revision`，不得静默覆盖双方修改。 |
| 台账原目录 | `GET`、`PUT /register/api/register-state` | 同时核对 `dataset` 和 `revision`。与订单文库在同一界面按公司筛选，但原目录只写旧记录，不写入订单或回件。 |
| 独立外送记录 | `GET`、`POST /outsource/api/records` | 按自身 `revision` 和 `data` 存取，不向其复制库检或财务数据。 |

**三处入口同一份档案。** 下列操作共用 `/gridsheet/api/library-archive`，本地 `/lab`、`/register` 可替换 `/gridsheet`。库检行由档案生成，不是把 PDF 贴在工作簿单元格里。权限以服务端校验为准。

| 请求 | 用途 |
| --- | --- |
| `GET` 无参数 | `rows[].plannedVendor` 是原单选定的公司，`batches[].vendor` 是该批实际公司。旧字段 `vendor` 可能含回件公司，不用于覆盖原计划。`companies` 提供可选公司，`canSetVendor`、`vendorEditable` 决定可否改选。 |
| `POST`，`action=setVendor` | 传 `revision`、`labRevision`、`orderNo`、`ref`、`vendor`。核对权限、两个版本、原单及文库归属、可编辑状态和三家公司白名单。只更新原单 `seq.seqco`，返回新的 `labRevision`；不新增流水。云表仍经原同步接口读写。 |
| `GET ?sheet=qc`、`GET ?orderNo=…` | 前者返回逐文库的库检行，后者取同单的编号、送出批次和报告。查询用编号，实际保存还要核对订单及文库 ID。 |
| `GET ?file=…`、`GET ?submissions=1&orderNo=…` | 取授权原件、按单回看历史提交。文件 ID 不能替代权限。 |
| `POST`，`action=extractPdf` | 传 `name` 和 `data`，只返回 `extracted` 供预填。解析失败不等于归档完成。 |
| `POST`，不带 `action` | 人工核对后提交 `revision`、`orderNo`、`vendor`、`receivedAt`、`externalNo`、`refs`、`fields`、`files`。返回档案 ID 和新版本。重试前先查原结果，当前人工登记不按外部报告号自动去重。 |
| `POST`，`action=dispatch` | 传 `revision`、`labRevision`、`orderNo`、`vendor`、`ref`、`amount`、`unit`。单次记录一条分批流水，核对剩余量、单位和锁定状态。旧版未传 `labRevision` 的请求兼容。 |
| `POST`，`action=dispatchBatch` | 传 `revision`、`labRevision` 和 `items: [{orderNo, ref, vendor, amount, unit}]`。同批可跨订单，每个编号只出现一次，实际公司取 `companies` 中的值。整组校验后一次写入，返回按请求顺序排列的 `ids` 和新 `revision`。不修改原单计划。 |

Index 混选时，先校验原目录版本，再提交订单组，最后通过 `PUT /register/api/register-state` 写原目录组。两组不共用事务。出现冲突或回执丢失时，按提示刷新核对两边的送测流水，不自动重试整批。复制送测单不会写入任何一组。

`refs[i]` 与 `libraryIds[i]` 成对。`fields[]` 保存 `{ref,name,value,unit}`，原值使用字符串，例如 `"0017"`。`files[]` 上传 `{ref,name,data}`；`ref` 为空表示整份报告共用，有编号时只属于对应行。隔离站例 `QA-CB16-1225` 对应 `CFX260007`、`CFX260008`，本地不预装。接邮箱时按来件去重，匹配不唯一的先放待核队列，保留原件和人工关联记录。**交接版没有接通真实邮箱。**

**需业务拍板：** 当前发号后 Index 即可查询，现有送测登记校验没有完整的“建库完成”门槛。正式开放写入前，需确认允许登记的时点、拆份时下单量是整单还是逐行，以及 OA 与云表谁能改量。不要把“能查到”当成“允许登记”。参考 [同步冲突](../tests/sheet-sync.test.mjs)、[档案关联](../tests/library-archive.test.mjs)、[PDF 预填](../tests/archive-pdf-browser.mjs)、[待核回件](../demo/mail-records.mjs)。

## 6. 票款与提成

`GET /staff/api/settlement` 取账本和 `revision`；`GET /staff/api/settlement/commissions` 取审核明细；`GET /sales/api/settlement/mine` 仅本人。下表均为 `POST /staff/api/settlement/` 后的动作。命令带 `requestId` 和读取时的 `revision`，同一人同请求同内容重试返回原 ID，同号改内容拒绝。发生版本冲突时刷新后核对，不要换请求号盲目重发。

**税则号类别。** `GET /staff/api/settlement` 返回常用 `taxCategories`：研发和技术服务、生物化学制剂、咨询服务费、会展会议费、劳务维修费、光学仪器、其他。新项目票和代收结算票均需 `taxCategory`（星号内原文，不含星号或控制符，最多 80 字），允许列表外类别。旧约价合同简化接口、历史原请求重放兼容；旧票没有该字段时不回填。

**发票识别和附件。** `POST /staff/api/settlement/invoice-read` 只需 `{image}`（不超过 3 MB 的图片转为 data URL），须内勤财务写权限，不占用账本写锁，不保存照片或创建流水。返回 `fields`：`issuer` 销方、`title` 购方、`issuerTaxId` / `titleTaxId` 税号、`at` 开票日期、`amount` 含税金额（元）、`invNo` 票号字符串、`taxCategory` 税则号类别、`invoiceItem` 票面项目。缺项留空，不凭购方推断归属。`invoice` 和 `collection-invoice` 保存时可带 `invoiceImage`、`issuerTaxId`、`titleTaxId`。流水 `hasInvoiceImage=true` 时，凭财务读权限通过 `GET /staff/api/settlement/invoice-image/:发票ID` 查看，不要传客户或原代收款 ID。见 [识别器](../yunzhun-staff-desk/invoice-photo.mjs) 和 [真实离线测试](../tests/invoice-reader-browser.mjs)。

**批量导入。** `/staff/api/settlement/invoice-import` 每份文件单独 `POST {name,file}`（data URL，PDF ≤ 8 MB / 5 页，JPEG、PNG、WebP ≤ 3 MB），返回 `{item,duplicate}`；`GET` 返回 `{items}`，不携带文件正文。`GET /invoice-import/:id` 取原件，`DELETE` 只移除待匹配项；原件和 `invoice-image/:id` 后追加 `/page/1` 可取 PDF 第一页 PNG。识别在锁外，写待匹配时与账本共用写锁、按文件摘要去重；待匹配最多 100 份、64 MB。确认时用 `importId` 代替 `invoiceImage`，原子写入发票、原件引用及 `posted` 状态，原请求可重放，其他并发匹配须拒绝。仅入账时更新 `financeRevision`。详见 [处理逻辑](../yunzhun-staff-desk/invoice-import.mjs) 和 [回归测试](../tests/invoice-import.test.mjs)。

**往来档案与免合同登记。** `GET /staff/api/settlement` 返回 `supportsDirectInvoice`、`supportsBuyerCreation`。`customers[].taxNo` 是单位税号的只读开票默认值，非联系人属性；`personal: true` 时使用姓名，不带税号。允许从档案另选购方。直接开票传 `createBuyer:true` 时，内勤可用 `title` 和 `titleTaxId` 在同一事务中新增购方单位，名称、税号均查重，不创建客户或结算账户。合作方 `partner` 新建、编辑、快速建档均需 `name` 和 `taxNo`（15 至 20 位字母或数字）。新票不传合同字段，不自动建合同。保留旧合同和历史发票关联。`invoiceItem` 仅兼容旧票和识别原文，开票无需填写票面项目或合作方单据号。

| 动作 | 接库注意点 |
| --- | --- |
| `invoice` | 项目归属 `customerId` 不随购销方改变。`issuerType=self/partner` 必须与销方 `issuer` 或 `partnerId` 一致；购方 `title`、`taxCategory`、`invNo`。按原客户分配项目票，不抵减客户欠款。云准直开同时计实开。 |
| `payment` | 代收须指定代收公司，不再要求凭据编号 `evidence`，历史编号保留。直收与代收统一按付款当日已签净额从早到晚回填，余款留在原流水 `converted` 上。旧 `/advance` 新请求等同 `/payment`，旧请求按原凭据重放，不改历史 `advances`。内勤 `availableAdvance = advanceBalance - reserved`；客户授权查询的 `advanceBalance` 仅返回可用部分。抵扣不再产生现金流。 |
| `collection-invoice` | 传 `customerId`、`paymentId`、`amount`、`at`、`invNo`、`taxCategory`，可带 `note`。从原代收款或历史代收预付取购方，销方固定云准。写 `collectionInvoices`，每笔原款最多一张有效结算票。不参与项目分配、预开和提成。 |
| `transfer` | `paymentId` 指向原代收款。`partial` 仅记实收；`settle` 确认损耗；`feeOnly` 仅结清已到账后的尾差。已开结算票时不能超收，未收齐不得结清。已结清后补票须与实收相等。转回不是客户第二次付款。 |
| `adjustment`、`reassign` | 分别处理减款和改挂，保留前后归属、原因及操作人。改挂另需权限。 |
| `review` | `operation` 为 `approve`、`hold`、`release`、`lock` 或 `pay`，传明细 `ids`。暂缓填 `reason`；发放填 `paidAt`，不触发转账。月锁另需已结束的 `month` 和全月已确认明细。 |

金额接口沿用元；[计算](../yunzhun-staff-desk/settlement.mjs) 按分处理，正式库存整数分或定点数，不能重复换算。[提成](../yunzhun-staff-desk/commissions.mjs) 按分配明细核对。交接书第 04 节同一张单应得到：已签 12,000 元，开票 12,000 元，客户欠款 0 元，公司到账 11,860 元，代收损耗 140 元，提成 420 元。回归见 [票款](../tests/finance.test.mjs)、[提成确认](../tests/commissions.test.mjs)、[发放防重](../tests/commission-payments.test.mjs)。

`GET /staff/api/settlement` 中，项目票的 `invoiceDue` 按已分配金额先覆盖最早发票，扣去已结算和预付预留；未分配的预开另列。原款 `collectionInvoice.invoiceDue` 为结算票减实际转回。`agencyDue` 有结算票时取票面未回额，否则取未结毛额 `agencyPending`。`totals.issued` 仅项目票，`selfIssued` 为云准自开项目票加结算票；`collectionIssued`、`collectionDue` 分别是结算票总额和票款未回，均不能替代 `netReceived`。`/alerts` 的 `collection_due` 默认为超过 30 天；`/export.xlsx` 单列代收结算票和已开票未回款。回归见 [临时客户转单](../tests/temp-conversion.test.mjs)、[双票结算](../tests/collection-invoice.test.mjs)。

## 7. 换库后补测

现有测试验证的是交接版本身。换库后另需做三个真实持久化测试：两台服务同时确认同一登记或登记同一笔款；保存工作簿和 OA 之间中断后恢复；从空库恢复备份并打开当时的签署原件和库检附件。每项记录测试单号、前后版本、重试结果与实际条数，按[交接书第 06 节](database-handoff.md)复核后再切换。
