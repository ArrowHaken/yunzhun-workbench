import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createProductionWorkbench } from '../server/index.mjs';

const TEST_DB_URL = process.env.YZ_TEST_DATABASE_URL || '';

function testViewerHeader(viewer) {
  return { 'x-yz-test-viewer': Buffer.from(JSON.stringify(viewer), 'utf8').toString('base64') };
}

async function makePngDataUrl({ width = 120, height = 48, drawInk = false } = {}) {
  const channels = 4;
  const buf = Buffer.alloc(width * height * channels, 255);
  if (drawInk) {
    // 绘制一条清晰的黑色折线笔迹以满足 handwriting() 墨迹像素校验
    for (let x = 15; x < width - 15; x++) {
      const y = Math.floor(height / 2 + Math.sin(x / 6) * 10);
      for (let dy = -1; dy <= 1; dy++) {
        const py = Math.max(0, Math.min(height - 1, y + dy));
        const idx = (py * width + x) * channels;
        buf[idx] = 20;
        buf[idx + 1] = 20;
        buf[idx + 2] = 20;
        buf[idx + 3] = 255;
      }
    }
  }
  const png = await sharp(buf, { raw: { width, height, channels } }).png().toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

function minimalPdfDataUrl(label = 'QC-REPORT-TEST') {
  const content = `%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>endobj\n% ${label}\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer<< /Size 4 /Root 1 0 R >>\nstartxref\n185\n%%EOF\n`;
  return `data:application/pdf;base64,${Buffer.from(content, 'utf8').toString('base64')}`;
}

async function reqJson(baseUrl, path, { method = 'GET', headers = {}, body } = {}) {
  const init = {
    method,
    headers: { ...headers },
    redirect: 'manual',
  };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${path}`, init);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, headers: res.headers, data };
}

test(
  'PostgreSQL 生产宿主全链路 6 大换库验收、RBAC 权限隔离、重启留存与双票财务对账',
  { skip: !TEST_DB_URL ? '未设置 YZ_TEST_DATABASE_URL，跳过真实 PostgreSQL 集成验收' : false },
  async () => {
    const tmpDir = fs.mkdtempSync(join(os.tmpdir(), 'yz-pg-prod-test-'));
    let wb = null;

    const adminViewer = { id: 'ap_admin_85', uid: 85, username: 'owner85' };
    const staffViewer = { id: 'ap_staff_01', uid: 201, username: 'staff_chen' };
    const salesViewer = { id: 'ap_sales_01', uid: 202, username: 'sales_zhang' };
    const labOpViewer = { id: 'ap_lab_01', uid: 203, username: 'lab_wang' };
    const reviewerViewer = { id: 'ap_rev_02', uid: 204, username: 'reviewer_li' };

    async function bootInstance(dir = tmpDir) {
      const instance = await createProductionWorkbench({
        db: { connectionString: TEST_DB_URL },
        dataDir: dir,
        bootstrapAdminUids: [85],
        allowLoopbackTestHeaders: true,
        readCount: async () => ({ fconc: '520000', fviab: '92.5' }),
      });
      await new Promise((r) => instance.mainServer.listen(0, '127.0.0.1', r));
      await new Promise((r) => instance.photoServer.listen(0, '127.0.0.1', r));
      await new Promise((r) => instance.portalServer.listen(0, '127.0.0.1', r));
      const mainUrl = `http://127.0.0.1:${instance.mainServer.address().port}`;
      const photoUrl = `http://127.0.0.1:${instance.photoServer.address().port}`;
      const portalUrl = `http://127.0.0.1:${instance.portalServer.address().port}`;
      return { instance, mainUrl, photoUrl, portalUrl };
    }

    try {
      let booted = await bootInstance();
      wb = booted.instance;
      let { mainUrl, photoUrl, portalUrl } = booted;

      // 清空测试库 yz schema 并重新初始化干净空库
      await wb.pool.query('DROP SCHEMA IF EXISTS yz CASCADE');
      await wb.close();
      booted = await bootInstance();
      wb = booted.instance;
      mainUrl = booted.mainUrl;
      photoUrl = booted.photoUrl;
      portalUrl = booted.portalUrl;

      // ======================================================================
      // 0. 验证身份门禁、UID 85 超管自动激活、员工角色审批与实验室手机双模配对
      // ======================================================================
      const anonRes = await reqJson(mainUrl, '/api/me');
      assert.equal(anonRes.status, 401, '未登录访问内部接口必须 401');

      // 其他员工首次访问自动进入 pending，且无任何业务权限
      for (const v of [staffViewer, salesViewer, labOpViewer, reviewerViewer]) {
        const r = await reqJson(mainUrl, '/api/me', { headers: testViewerHeader(v) });
        assert.equal(r.status, 403, '未授权新员工必须被 403 拦截进入待审批态');
      }

      // UID 85 登录自动成为 active admin，且内部顶部导航栏不再包含「客户页」
      const adminMe = await reqJson(mainUrl, '/api/me', { headers: testViewerHeader(adminViewer) });
      assert.equal(adminMe.status, 200);
      assert.equal(adminMe.data.account.isAdmin, true);
      assert.equal(
        adminMe.data.apps.some((a) => a.id === 'customer-portal'),
        false,
        '内部工作台顶部导航栏不应再暴露客户页页签'
      );

      // 独立客户页端口身份契约与隔离核验
      const portalIdent = await reqJson(portalUrl, '/.well-known/catsco-app.json');
      assert.equal(portalIdent.status, 200);
      assert.equal(portalIdent.data.app_id, 'yunzhun-portal');

      // 验证「测试期免审批自动开通」网页开关：开启时新员工自动获得业务角色（不含超管），关闭后立即恢复严格 403 门禁
      const toggleOn = await reqJson(mainUrl, '/app/admin/api/settings/trial-auto-approve', {
        method: 'PUT',
        headers: testViewerHeader(adminViewer),
        body: { enabled: true },
      });
      assert.equal(toggleOn.status, 200);
      assert.equal(toggleOn.data.trialAutoApprove, true);

      const trialGuest = { id: 'ap_trial_999', uid: 999, username: 'trial_tester' };
      const trialMe = await reqJson(mainUrl, '/api/me', { headers: testViewerHeader(trialGuest) });
      assert.equal(trialMe.status, 200, '开启免审批模式后新 CatsCo 员工首次打开应直接放行');
      assert.equal(trialMe.data.account.isAdmin, false, '测试期自动放行绝不可赋予超管权限');
      assert.deepEqual(trialMe.data.account.roles, ['staff', 'sales', 'lab', 'reviewer']);

      const toggleOff = await reqJson(mainUrl, '/app/admin/api/settings/trial-auto-approve', {
        method: 'PUT',
        headers: testViewerHeader(adminViewer),
        body: { enabled: false },
      });
      assert.equal(toggleOff.status, 200);
      assert.equal(toggleOff.data.trialAutoApprove, false);

      const strictGuest = { id: 'ap_strict_998', uid: 998, username: 'strict_tester' };
      const strictMe = await reqJson(mainUrl, '/api/me', { headers: testViewerHeader(strictGuest) });
      assert.equal(strictMe.status, 403, '关闭免审批模式后新账号必须立即恢复 403 待审批拦截');

      const overview = await reqJson(mainUrl, '/app/admin/api/overview', { headers: testViewerHeader(adminViewer) });
      assert.equal(overview.status, 200);
      assert.equal(overview.data.accounts.length, 7);

      const findAcc = (uid) => overview.data.accounts.find((a) => a.uid === uid);
      const staffAcc = findAcc(201);
      const salesAcc = findAcc(202);
      const labOpAcc = findAcc(203);
      const revAcc = findAcc(204);

      // 超管分别授权四类角色
      const grantConfigs = [
        [staffAcc.id, { displayName: '内勤小陈', status: 'active', roles: ['staff'], permissions: { canReadFinance: true, canWriteFinance: true, canReassignFinance: true, canManageTemplates: true, canWriteArchive: true, canWriteRegister: true } }],
        [salesAcc.id, { displayName: '销售小张', status: 'active', roles: ['sales'], permissions: {} }],
        [labOpAcc.id, { displayName: '实验员小王', status: 'active', roles: ['lab'], permissions: { canWriteArchive: true, canWriteRegister: true } }],
        // 实验主管（单独赋予 reviewer 角色即默认包含实验员全套操作权 + 评级复核权）
        [revAcc.id, { displayName: '实验主管老李', status: 'active', roles: ['reviewer'], permissions: { canWriteArchive: true, canWriteRegister: true } }],
      ];
      for (const [id, cfg] of grantConfigs) {
        const res = await reqJson(mainUrl, `/app/admin/api/accounts/${id}`, {
          method: 'PUT',
          headers: testViewerHeader(adminViewer),
          body: cfg,
        });
        assert.equal(res.status, 200);
      }

      // 验证销售不能越权看内勤财务
      const salesTryStaff = await reqJson(mainUrl, '/app/staff-desk/api/settlement', {
        headers: testViewerHeader(salesViewer),
      });
      assert.equal(salesTryStaff.status, 403, '销售越权访问内勤财务必须 403');

      const optionsPath = '/app/admin/api/member-options';
      const adminHeaders = testViewerHeader(adminViewer);
      const operatorHeaders = testViewerHeader(labOpViewer);
      const readOverview = async () => (await reqJson(mainUrl, '/app/admin/api/overview', { headers: adminHeaders })).data;
      const grantHeaders = { ...adminHeaders, 'x-yz-admin': 'accounts', origin: mainUrl };
      const batch = (accounts, headers = grantHeaders) => reqJson(mainUrl, '/app/admin/api/accounts', {
        method: 'PUT', headers, body: { accounts },
      });
      const patch = (view, target, fields) => ({ id: target.id, version: view.accounts.find(a => a.id === target.id).version, ...fields });
      const before = await readOverview();
      const owner = adminMe.data.account;
      const strict = findAcc(strictGuest.uid);
      const first = patch(before, strict, { displayName: '备用成员', roles: ['staff'], status: 'disabled' });
      const second = patch(before, staffAcc, { permissions: { canReassignFinance: false } });
      assert.ok(first.version);
      assert.equal((await batch([first], adminHeaders)).status, 403);
      assert.equal((await batch([first], { ...grantHeaders, origin: 'https://unrelated.invalid' })).status, 403);
      assert.equal((await batch([first], { ...operatorHeaders, 'x-yz-admin': 'accounts' })).status, 403);
      for (const bad of [first, { ...second, version: '' }, { ...second, roles: ['unknown'] },
        { ...second, permissions: { canWriteRecords: true } }, { ...second, permissions: { canWriteFinance: 1 } },
        { ...second, displayName: '  ' }, { ...second, username: 'invalid' }]) {
        assert.equal((await batch([first, bad])).status, 400);
      }
      assert.equal((await batch([first, patch(before, owner, { status: 'disabled' })])).status, 409);
      assert.equal((await batch([first, { ...second, customerIds: ['unavailable'] }])).status, 409);
      assert.equal((await readOverview()).accounts.find(a => a.id === strict.id).version, first.version);
      const concurrent = await Promise.all([batch([first, second]), batch([first, second])]);
      assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
      assert.deepEqual(concurrent.find(r => r.status === 200).data, { ok: true, updated: 2 });
      const after = await readOverview();
      assert.equal(after.accounts.find(a => a.id === strict.id).displayName, '备用成员');
      assert.equal(after.accounts.find(a => a.id === staffAcc.id).permissions.canReassignFinance, false);
      assert.equal(after.accounts.find(a => a.id === staffAcc.id).permissions.canWriteFinance, true);
      assert.equal(after.accounts.find(a => a.id === labOpAcc.id).version, before.accounts.find(a => a.id === labOpAcc.id).version);
      assert.equal((await batch([patch(after, strict, { status: 'active', roles: ['admin'] }),
        patch(after, staffAcc, { permissions: { canReassignFinance: true } })])).status, 200);
      const twoAdmins = await readOverview();
      assert.equal((await batch([patch(twoAdmins, strict, { status: 'disabled' }), patch(twoAdmins, owner, { roles: [] })])).status, 409);
      assert.equal((await batch([patch(twoAdmins, strict, { status: 'pending', roles: [] })])).status, 200);
      const excelPath = `${mainUrl}/app/admin/exceljs.min.js`;
      assert.equal((await fetch(excelPath, { headers: operatorHeaders })).status, 403);
      const excel = await fetch(excelPath, { headers: adminHeaders });
      assert.match(excel.headers.get('content-type'), /javascript/);
      assert.ok((await excel.arrayBuffer()).byteLength > 100000);
      assert.equal((await reqJson(mainUrl, optionsPath, { headers: operatorHeaders })).status, 403);
      const settings = await reqJson(mainUrl, optionsPath, { headers: adminHeaders });
      assert.equal(settings.data.revision, 0);
      const options = { revision: 0, operator: [labOpAcc.id], operatorNames: ['共享甲', ' 实验员小王 ', '共享甲'], checker: [], checkerNames: ['共享乙'] };
      const updateOptions = (headers) => reqJson(mainUrl, optionsPath, { method: 'POST', headers, body: options });
      assert.equal((await updateOptions(adminHeaders)).status, 403);
      const adminWrite = { ...adminHeaders, 'x-yz-admin': 'member-options', origin: mainUrl };
      assert.equal((await reqJson(mainUrl, optionsPath, { method: 'POST', headers: adminWrite, body: { ...options, checkerNames: ['=1'] } })).status, 400);
      const writes = await Promise.all([updateOptions(adminWrite), updateOptions(adminWrite)]);
      assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
      const choices = { operator: ['实验员小王', '共享甲'], checker: ['共享乙'] };
      assert.equal((await readOverview()).accounts.length, before.accounts.length);
      for (const app of ['lab-oa', 'gridsheet']) {
        const html = await (await fetch(`${mainUrl}/app/${app}/`, { headers: operatorHeaders })).text();
        assert.ok(html.includes(`window.YZ_MEMBER_OPTIONS=${JSON.stringify(choices)};`));
        const result = await reqJson(mainUrl, `/app/${app}/api/member-choices`, { headers: operatorHeaders });
        assert.deepEqual(result.data, { ok: true, choices });
      }
      const operatorMe = await reqJson(mainUrl, '/app/lab-oa/api/me', { headers: operatorHeaders });
      assert.equal(operatorMe.data.viewer.canReviewGrades, false);
      assert.equal(operatorMe.data.viewer.canReviewOwnGrades, false);

      // 验证手机拍照端双模鉴权：未配对 401 -> 配对码兑换 -> 成功访问 -> 超管吊销后立即 401
      const unauthPhoto = await reqJson(photoUrl, '/api/photo-needs');
      assert.equal(unauthPhoto.status, 401);

      const pairCreated = await reqJson(mainUrl, '/app/lab-oa/api/photo-pair/create', {
        method: 'POST',
        headers: testViewerHeader(labOpViewer),
        body: {},
      });
      assert.equal(pairCreated.status, 200);
      assert.equal(pairCreated.data.code.length, 6);

      const redeemed = await reqJson(photoUrl, '/api/photo-pair/redeem', {
        method: 'POST',
        body: { code: pairCreated.data.code, deviceName: '细胞间测试机' },
      });
      assert.equal(redeemed.status, 200);
      const photoCookie = redeemed.headers.get('set-cookie').split(';')[0];
      assert.match(photoCookie, /^yz_photo_device=/);

      const authedPhotoNeeds = await reqJson(photoUrl, '/api/photo-needs', {
        headers: { cookie: photoCookie },
      });
      assert.equal(authedPhotoNeeds.status, 200);
      const phoneHeaders = { cookie: photoCookie };
      const phonePage = await fetch(`${photoUrl}/`, { headers: phoneHeaders });
      assert.match(await phonePage.text(), /capture="environment"/);
      assert.equal((await fetch(`${photoUrl}/order-icons.svg`, { headers: phoneHeaders })).status, 200);

      // ======================================================================
      // 1. 验收项一：同名客户防合并、临时客户转单、销售禁代确认、连续两次确认幂等 + 重启留存
      // ======================================================================
      // 内勤建正式单位客户「林老师」（华南大学）并维护单位税号
      const formalCustRes = await reqJson(mainUrl, '/app/staff-desk/api/ct/customer', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: { name: '林老师', company: '华南生命大学', kind: 'company', phones: ['13800138001'] },
      });
      assert.equal(formalCustRes.status, 200);
      const formalCustId = formalCustRes.data.customer.id;
      const formalCompanyId = formalCustRes.data.customer.companyId;

      const setTaxRes = await reqJson(mainUrl, `/app/staff-desk/api/companies/${formalCompanyId}`, {
        method: 'PUT',
        headers: testViewerHeader(staffViewer),
        body: { name: '华南生命大学', kind: 'company', tax: '91440101MA59ABCDEF' },
      });
      assert.equal(setTaxRes.status, 200);

      // 超管把该正式客户也授权给销售小张
      assert.equal((await batch([patch(await readOverview(), salesAcc, { customerIds: [formalCustId] })])).status, 200);
      assert.equal((await batch([patch(await readOverview(), salesAcc, { permissions: { canReadFinance: false } })])).status, 200);
      assert.deepEqual((await readOverview()).grants[salesAcc.id], [formalCustId]);

      // 销售小张另建同名临时客户「林老师」
      const tempCustRes = await reqJson(mainUrl, '/app/sales/api/ct/customer', {
        method: 'POST',
        headers: testViewerHeader(salesViewer),
        body: { name: '林老师', pending: true, phones: ['13900139002'] },
      });
      assert.equal(tempCustRes.status, 200);
      const tempCust = tempCustRes.data.customer;
      assert.notEqual(tempCust.id, formalCustId, '同名临时客户绝不能与正式客户合并');

      // 获取销售视角下的客户专属码，并确认对客 portalUrl 指向独立客户页端口
      const salesList = await reqJson(mainUrl, '/app/sales/api/ct/list', { headers: testViewerHeader(salesViewer) });
      assert.equal(salesList.status, 200);
      assert.equal(salesList.data.salesIdentity, '销售小张');
      assert.equal(salesList.data.portalUrl, `${portalUrl}/`, '对客门户地址必须指向独立客户页入口');
      const tempCustWithCode = salesList.data.customers.find((c) => c.id === tempCust.id);
      assert.ok(tempCustWithCode?.code, '临时客户必须生成专属码');

      const salesHeaders = testViewerHeader(salesViewer);
      const profileWrite = await reqJson(mainUrl, '/app/sales/api/my-signature', {
        method: 'POST', headers: salesHeaders,
        body: { sellerId: salesAcc.id, revision: 0, displayName: '测试工作姓名', phone: '020-00000001' },
      });
      assert.equal(profileWrite.status, 200);
      assert.equal((await reqJson(mainUrl, '/app/sales/api/intake', {
        method: 'POST', headers: salesHeaders,
        body: { requestId: 'missing-count', customerId: tempCust.id, names: ['A'] },
      })).data.code, 'INVALID_SAMPLE_COUNT');

      // 销售为临时客户代填一份送样登记（2 份样本，普通测序，单价 6000 元/份）
      const intakeRes = await reqJson(mainUrl, '/app/sales/api/intake', {
        method: 'POST',
        headers: testViewerHeader(salesViewer),
        body: {
          customerId: tempCust.id,
          requestId: 'req-intake-001',
          send: '2026-12-29',
          type: '细胞悬液',
          species: '人',
          site: '外周血',
          kit: '10X 3端 v4（GEMX）',
          seq: true,
          platform: 'Illumina NovaSeq 6000',
          readlen: 'PE150',
          parts: [{ name: '主库', amount: '60', unit: 'G' }],
          count: 2,
          names: ['PBMC-A', 'PBMC-B'],
          unitPrice: '',
          ship: '冰袋/碎冰',
          agent: '林老师课题组',
          phone: '13900139002',
        },
      });
      assert.equal(intakeRes.status, 200);
      const intakeId = intakeRes.data.id;

      // 客户直接在独立客户页端口 (portalUrl) 用专属码登录客户门户
      const custLookup = await reqJson(portalUrl, '/api/lookup', {
        method: 'POST',
        body: { code: tempCustWithCode.code },
      });
      assert.equal(custLookup.status, 200);
      const custSessionToken = custLookup.data.token;

      // 安全防线验证：若浏览器同时携带已登录销售账号身份尝试替客户点确认 -> 必须 403 拦截！
      const salesSpoofConfirm = await reqJson(portalUrl, '/api/intake/confirm', {
        method: 'POST',
        headers: { ...testViewerHeader(salesViewer), 'x-view-token': custSessionToken },
        body: { id: intakeId },
      });
      assert.equal(salesSpoofConfirm.status, 403, '已登录销售同浏览器代点确认必须 403 拦截');

      // 客户本人（无 CatsCo 登录态）在独立客户页端口连续点击确认两次
      const confirm1 = await reqJson(portalUrl, '/api/intake/confirm', {
        method: 'POST',
        headers: { 'x-view-token': custSessionToken },
        body: { id: intakeId },
      });
      const confirm2 = await reqJson(portalUrl, '/api/intake/confirm', {
        method: 'POST',
        headers: { 'x-view-token': custSessionToken },
        body: { id: intakeId },
      });
      assert.equal(confirm1.status, 200);
      assert.equal(confirm2.status, 200);
      assert.equal(confirm1.data.orderId, confirm2.data.orderId, '连续确认两次必须返回同一张主单');
      const mainOrderId = confirm1.data.orderId;
      const mainOrderNo = confirm1.data.orderNo;
      assert.match(mainOrderNo, /^PO-20261229-\d{2}$/);

      // 关闭进程并彻底重启新实例，核验抗重启持久化！
      await wb.close();
      booted = await bootInstance();
      wb = booted.instance;
      mainUrl = booted.mainUrl;
      photoUrl = booted.photoUrl;
      portalUrl = booted.portalUrl;

      // 重启后：销售待转单应为空，主单仅 1 张，实验台订单仅 1 张，客户原会话仍有效
      const salesOrdersAfterRestart = await reqJson(mainUrl, '/app/sales/api/orders', {
        headers: testViewerHeader(salesViewer),
      });
      assert.equal(salesOrdersAfterRestart.data.intakes.length, 0, '已转单登记重启后不再占用待转单列表');
      assert.equal(salesOrdersAfterRestart.data.orders.length, 1, '重启后只存在一张主单');
      assert.equal(salesOrdersAfterRestart.data.orders[0].data.salesname, '测试工作姓名');
      const profile = await reqJson(mainUrl, '/app/sales/api/my-profile', { headers: salesHeaders });
      assert.deepEqual(profile.data, { ok: true, sellerId: salesAcc.id, name: '销售小张', displayName: '测试工作姓名', revision: 1 });
      const restoredChoices = await reqJson(mainUrl, '/app/lab-oa/api/member-choices', { headers: operatorHeaders });
      assert.deepEqual(restoredChoices.data.choices, choices);
      const reset = await reqJson(mainUrl, optionsPath, { method: 'POST', headers: { ...adminWrite, origin: mainUrl }, body: { revision: 1, checker: null } });
      assert.deepEqual(reset.data.checkerNames, []);
      assert.deepEqual(reset.data.operatorNames, ['共享甲', '实验员小王']);

      const labState1 = await reqJson(mainUrl, '/app/lab-oa/api/state', { headers: testViewerHeader(labOpViewer) });
      assert.equal(labState1.status, 200);
      assert.equal(labState1.data.state.ORDERS.length, 1, '实验端同步仅生成一张实验单');
      assert.equal(labState1.data.state.LIBRARIES.length, 0, '新单发计划前没有文库编号');

      // 内勤将临时客户「林老师」补档转正，原专属码与原会话仍能查到该订单
      const directory = await reqJson(mainUrl, '/app/staff-desk/api/companies', { headers: testViewerHeader(staffViewer) });
      assert.equal(directory.data.supportsReviewGroup, true);
      const reviewTempRes = await reqJson(mainUrl, '/app/staff-desk/api/ct/customer-review', {
        method: 'POST',
        headers: { ...testViewerHeader(staffViewer), 'x-directory-revision': String(directory.data.directoryRevision) },
        body: { id: tempCust.id, name: '林老师', company: '东湖医学院', kind: 'company', newGroupName: '测试组' },
      });
      assert.equal(reviewTempRes.status, 200);
      assert.equal(reviewTempRes.data.customer.id, tempCust.id);
      assert.equal(reviewTempRes.data.customer.code, tempCustWithCode.code);
      const groupResult = await reqJson(mainUrl, '/app/staff-desk/api/groups', { headers: testViewerHeader(staffViewer) });
      const newGroup = groupResult.data.groups.find(g => g.id === reviewTempRes.data.customer.groupId);
      assert.equal(newGroup.name, '测试组');
      assert.equal(newGroup.companyId, reviewTempRes.data.customer.companyId);

      const custOrdersAfterReview = await reqJson(mainUrl, '/app/customer-portal/api/orders', {
        headers: { 'x-view-token': custSessionToken },
      });
      assert.equal(custOrdersAfterReview.status, 200);
      assert.equal(custOrdersAfterReview.data.orders.length, 1);
      assert.equal(custOrdersAfterReview.data.orders[0].id, mainOrderId);

      // ======================================================================
      // 2. 验收项二：双窗口乐观锁冲突、实验主管同账号审核、计划拆份“2份->1份->重启->2份”复用原号
      // ======================================================================
      const st0 = labState1.data.state;
      const labOrderId = st0.ORDERS[0].id;
      const [s1, s2] = st0.SAMPLES.filter((s) => s.oid === labOrderId);

      // 实验员小王通过已配对手机上传细胞计数图并关联到样本 1
      const samplePhotoDataUrl = await makePngDataUrl({ drawInk: true });
      const upPhoto = await reqJson(photoUrl, '/api/photo', {
        method: 'POST',
        headers: { cookie: photoCookie },
        body: { image: samplePhotoDataUrl },
      });
      assert.equal(upPhoto.status, 200);
      const photoFileKey = upPhoto.data.file;

      const linkPhoto = await reqJson(photoUrl, '/api/photo-link', {
        method: 'POST',
        headers: { cookie: photoCookie },
        body: { sid: s1.id, stage: 'dissoc', field: 'countimg', file: photoFileKey, previous: '' },
      });
      assert.equal(linkPhoto.status, 200);

      // 双窗口乐观锁冲突测试：拿过期 st0 (rev=1) 提交必报 409 version_conflict
      const staleSave = await reqJson(mainUrl, '/app/lab-oa/api/state', {
        method: 'POST',
        headers: testViewerHeader(labOpViewer),
        body: { baseState: st0, state: { ...st0, OID: labOrderId } },
      });
      assert.equal(staleSave.status, 409);

      // 读取最新状态，实验员小王正式提交收样（触发开工日）与解离阶段（B 级需审核）
      const latestLabRes = await reqJson(mainUrl, '/app/lab-oa/api/state', { headers: testViewerHeader(labOpViewer) });
      const cur = structuredClone(latestLabRes.data.state);
      cur.OID = labOrderId;
      cur.ORD[labOrderId].recv = { op: '实验员小王', chk: '审核人老李', arrive: '2026-12-29', arrtime: '10:00', ship: '冰袋/碎冰', ok: '合格' };
      cur.ORD[labOrderId].dissoc = { op: '实验员小王', chk: '审核人老李', opdate: '2026-12-29' };
      for (const sm of [s1, s2]) {
        const target = cur.SAMPLES.find((x) => x.id === sm.id);
        target.st.recv = { state: '已提交', by: '实验员小王', at: '2026-12-29 10:05' };
        target.st.dissoc = {
          state: '待审核',
          by: '实验员小王',
          submittedById: labOpAcc.id,
          at: '2026-12-29 11:00',
          review: { state: 'pending', grade: 'B' },
        };
        cur.D[sm.id].dissoc = {
          ...(cur.D[sm.id].dissoc || {}),
          fvol: '0.5',
          fconc: '450000',
          fviab: '86',
          fclump: '7',
          fdebris: '9',
          grade: 'B',
        };
      }
      const submitDissoc = await reqJson(mainUrl, '/app/lab-oa/api/state', {
        method: 'POST',
        headers: testViewerHeader(labOpViewer),
        body: { baseState: latestLabRes.data.state, state: cur },
      });
      assert.equal(submitDissoc.status, 200);

      const review = (viewer, rev, sampleId) => reqJson(mainUrl, '/app/lab-oa/api/state', {
        method: 'POST', headers: testViewerHeader(viewer),
        body: { action: 'grade_review', rev, sampleId, grade: 'B' },
      });
      const setLabRoles = roles => reqJson(mainUrl, `/app/admin/api/accounts/${labOpAcc.id}`, {
        method: 'PUT', headers: adminHeaders,
        body: { ...grantConfigs.find(([id]) => id === labOpAcc.id)[1], roles },
      });
      const submittedRev = submitDissoc.data.rev;
      assert.equal((await review(labOpViewer, submittedRev, s1.id)).status, 403);
      assert.equal((await setLabRoles(['lab', 'admin'])).status, 200);
      const adminOnly = await reqJson(mainUrl, '/app/lab-oa/api/me', { headers: operatorHeaders });
      assert.equal(adminOnly.data.viewer.canReviewGrades, true);
      assert.equal(adminOnly.data.viewer.canReviewOwnGrades, false);
      assert.equal((await review(labOpViewer, submittedRev, s1.id)).status, 403);

      assert.equal((await setLabRoles(['reviewer'])).status, 200);
      const supervisor = await reqJson(mainUrl, '/app/lab-oa/api/me', { headers: operatorHeaders });
      assert.equal(supervisor.data.viewer.canReviewOwnGrades, true);
      const selfReview = await review(labOpViewer, submittedRev, s1.id);
      assert.equal(selfReview.status, 200, '实验主管可审核本账号提交的记录');
      const reviewed = selfReview.data.state.SAMPLES.find(s => s.id === s1.id).st.dissoc;
      assert.equal(reviewed.submittedById, labOpAcc.id);
      assert.equal(reviewed.review.byId, labOpAcc.id);
      const reviewedRev = selfReview.data.rev;
      assert.equal((await review(labOpViewer, submittedRev, s2.id)).status, 409, '旧版本不能覆盖审核结果');
      assert.equal((await review(labOpViewer, reviewedRev, s1.id)).status, 409, '不能重复审核');
      assert.equal((await setLabRoles(['lab'])).status, 200);
      assert.equal((await review(labOpViewer, reviewedRev, s2.id)).status, 403, '撤销主管角色立即生效');
      await assert.rejects(wb.pool.query(
        `INSERT INTO yz.lab_grade_reviews (id, lab_order_id, sample_id, grade, submitter_id, reviewer_id, lab_rev)
         VALUES ($1, $2, $3, 'B', $4, $4, $5)`, [randomUUID(), labOrderId, s2.id, labOpAcc.id, reviewedRev]
      ), { code: '23514', constraint: 'chk_yz_supervisor_grade_review' });
      assert.equal((await review(reviewerViewer, reviewedRev, s2.id)).status, 200, '另一主管可跨账号审核');
      const readAudits = async () => (await wb.pool.query(
        'SELECT sample_id, submitter_id, reviewer_id FROM yz.lab_grade_reviews WHERE lab_order_id=$1 ORDER BY lab_rev', [labOrderId]
      )).rows;
      const audits = [
        { sample_id: s1.id, submitter_id: labOpAcc.id, reviewer_id: labOpAcc.id },
        { sample_id: s2.id, submitter_id: labOpAcc.id, reviewer_id: revAcc.id },
      ];
      assert.deepEqual(await readAudits(), audits);

      // 销售获取质检报告码、标记已发报告，并发计划将样本 1 拆为 2 份、样本 2 做 0 份（共 2 份执行量，刚好总价 12,000 元！）
      const salesAfterQc = await reqJson(mainUrl, '/app/sales/api/orders', { headers: testViewerHeader(salesViewer) });
      const salesOrderView = salesAfterQc.data.orders.find((o) => o.id === mainOrderId);
      assert.equal(salesOrderView.data.kit, '10X 3端 v4（GEMX）');
      assert.equal(salesOrderView.serviceType, '10X 3端 v4（GEMX）单细胞测序服务');
      assert.ok(salesOrderView.reportCode, '两份样本审核通过后应生成质检报告码');

      const sentRes = await reqJson(mainUrl, `/app/sales/api/orders/${labOrderId}/report-sent`, {
        method: 'POST',
        headers: testViewerHeader(salesViewer),
        body: { code: salesOrderView.reportCode },
      });
      assert.equal(sentRes.status, 200);

      // 第一次发计划：PBMC-A 拆 2 份，PBMC-B 0 份
      const plan1 = await reqJson(mainUrl, `/app/sales/api/orders/${labOrderId}/load-plan`, {
        method: 'POST',
        headers: testViewerHeader(salesViewer),
        body: {
          code: salesOrderView.reportCode,
          samples: [
            { name: 'PBMC-A', execCount: 2 },
            { name: 'PBMC-B', execCount: 0 },
          ],
        },
      });
      assert.equal(plan1.status, 200);

      const labAfterPlan1 = (await reqJson(mainUrl, '/app/lab-oa/api/state', { headers: testViewerHeader(labOpViewer) })).data.state;
      const initialLibIds = labAfterPlan1.LIBRARIES.map((l) => l.id);
      const initialLibNos = labAfterPlan1.LIBRARIES.map((l) => l.no);
      assert.equal(initialLibNos.length, 2, '拆两份后应分配 2 个唯一文库号');
      const noticeRev1 = labAfterPlan1.LOADPLAN.find((p) => p.orderId === labOrderId).notice.revision;

      // 更正计划为 1 份 -> 重启服务 -> 再次恢复为 2 份，核验原 ID 与文库号被无损复用 ([P1-2])
      const planShrink = await reqJson(mainUrl, `/app/sales/api/orders/${labOrderId}/load-plan`, {
        method: 'POST',
        headers: testViewerHeader(salesViewer),
        body: {
          code: salesOrderView.reportCode,
          revision: noticeRev1,
          samples: [
            { name: 'PBMC-A', execCount: 1 },
            { name: 'PBMC-B', execCount: 0 },
          ],
        },
      });
      assert.equal(planShrink.status, 200);

      await wb.close();
      booted = await bootInstance();
      wb = booted.instance;
      mainUrl = booted.mainUrl;
      photoUrl = booted.photoUrl;
      portalUrl = booted.portalUrl;

      const labMid = (await reqJson(mainUrl, '/app/lab-oa/api/state', { headers: testViewerHeader(labOpViewer) })).data.state;
      const noticeRev2 = labMid.LOADPLAN.find((p) => p.orderId === labOrderId).notice.revision;

      const planRestore = await reqJson(mainUrl, `/app/sales/api/orders/${labOrderId}/load-plan`, {
        method: 'POST',
        headers: testViewerHeader(salesViewer),
        body: {
          code: salesOrderView.reportCode,
          revision: noticeRev2,
          samples: [
            { name: 'PBMC-A', execCount: 2 },
            { name: 'PBMC-B', execCount: 0 },
          ],
        },
      });
      assert.equal(planRestore.status, 200);

      const labRestored = (await reqJson(mainUrl, '/app/lab-oa/api/state', { headers: testViewerHeader(labOpViewer) })).data.state;
      const activeLibs = labRestored.LIBRARIES.filter((l) => !l.loadExcluded && !l.voided);
      assert.deepEqual(activeLibs.map((l) => l.id), initialLibIds, '重启后恢复两份计划必须复用原拆份文库 ID');
      assert.deepEqual(activeLibs.map((l) => l.no), initialLibNos, '重启后恢复两份计划必须复用原文库编号');

      // ======================================================================
      // 3 & 4. 验收项三、四：送测公司改选批次隔离、外部库检 PDF 挂多文库 + 云表重复同步不造行
      // ======================================================================
      const [ref1, ref2] = initialLibNos;
      const arch0 = (await reqJson(mainUrl, '/app/index-ledger/api/library-archive', { headers: testViewerHeader(staffViewer) })).data;

      // 仅给 ref1 选“诺禾”，ref2 不选
      const setV1 = await reqJson(mainUrl, '/app/index-ledger/api/library-archive', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: { action: 'setVendor', revision: arch0.revision, labRevision: arch0.labRevision, orderNo: mainOrderNo, ref: ref1, vendor: '诺禾' },
      });
      assert.equal(setV1.status, 200);

      // ref1 向“诺禾”分批送测 20 G（总约定量 60 G）
      const arch1 = (await reqJson(mainUrl, '/app/index-ledger/api/library-archive', { headers: testViewerHeader(staffViewer) })).data;
      const disp1 = await reqJson(mainUrl, '/app/index-ledger/api/library-archive', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: { action: 'dispatch', revision: arch1.revision, labRevision: arch1.labRevision, orderNo: mainOrderNo, vendor: '诺禾', ref: ref1, amount: 20, unit: 'G' },
      });
      assert.equal(disp1.status, 200);

      // 将 ref1 改选为“瑞普基因”
      const arch2 = (await reqJson(mainUrl, '/app/index-ledger/api/library-archive', { headers: testViewerHeader(staffViewer) })).data;
      const setV2 = await reqJson(mainUrl, '/app/index-ledger/api/library-archive', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: { action: 'setVendor', revision: arch2.revision, labRevision: arch2.labRevision, orderNo: mainOrderNo, ref: ref1, vendor: '瑞普基因' },
      });
      assert.equal(setV2.status, 200);

      const arch3 = (await reqJson(mainUrl, '/app/index-ledger/api/library-archive', { headers: testViewerHeader(staffViewer) })).data;
      const row1 = arch3.rows.find((r) => r.ref === ref1);
      const row2 = arch3.rows.find((r) => r.ref === ref2);
      assert.equal(row2.plannedVendor, '', '同单另一份文库未受影响');
      assert.equal(row1.plannedVendor, '瑞普基因', '剩余量归新公司');
      assert.equal(row1.remaining, 40, '改选公司不新增批次，剩余量仍为 40 G');
      assert.equal(row1.batches.length, 1);
      assert.equal(row1.batches[0].vendor, '诺禾', '历史批次仍保留在原送测公司诺禾名下');

      // 外部库检：一份报告挂 ref1、ref2 两个编号（1 份共用 PDF + 2 张各自专属附图），再对 ref1 收第二份报告
      const pdfData = minimalPdfDataUrl('QC-SHARED-001');
      const img1 = await makePngDataUrl({ width: 64, height: 32, drawInk: true });
      const img2 = await makePngDataUrl({ width: 64, height: 32, drawInk: false });

      const rep1 = await reqJson(mainUrl, '/app/gridsheet/api/library-archive', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: {
          revision: arch3.revision,
          orderNo: mainOrderNo,
          vendor: '诺禾',
          receivedAt: '2026-12-29',
          externalNo: 'QA-TEST-001',
          refs: [ref1, ref2],
          fields: [
            { ref: ref1, name: '浓度', value: '0017', unit: 'ng/uL' },
            { ref: ref2, name: '浓度', value: '0023', unit: 'ng/uL' },
          ],
          files: [
            { ref: '', name: 'shared-report.pdf', data: pdfData },
            { ref: ref1, name: 'peak-1.png', data: img1 },
            { ref: ref2, name: 'peak-2.png', data: img2 },
          ],
        },
      });
      assert.equal(rep1.status, 200);

      const rep2 = await reqJson(mainUrl, '/app/gridsheet/api/library-archive', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: {
          revision: rep1.data.revision,
          orderNo: mainOrderNo,
          vendor: '瑞普基因',
          receivedAt: '2026-12-29',
          externalNo: 'QA-TEST-002',
          refs: [ref1],
          fields: [{ ref: ref1, name: '二次库检浓度', value: '18.5', unit: 'ng/uL' }],
          files: [],
        },
      });
      assert.equal(rep2.status, 200);

      const qcSheetRes = await reqJson(mainUrl, '/app/gridsheet/api/library-archive?sheet=qc', {
        headers: testViewerHeader(staffViewer),
      });
      assert.equal(qcSheetRes.status, 200);
      assert.equal(qcSheetRes.data.rows.length, 3, '首份报告两行 + 第二份报告独立一行 = 3 行');
      const r1Rows = qcSheetRes.data.rows.filter((r) => r.externalNo === 'QA-TEST-001');
      assert.equal(r1Rows[0].files.length, 2, '每行包含 1 份共用 PDF + 1 张自身附图，不串行');
      assert.equal(r1Rows[1].files.length, 2);

      // 下载原件核验
      const pdfFileId = r1Rows[0].files.find((f) => f.name === 'shared-report.pdf').id;
      const pdfDownload = await fetch(`${mainUrl}/app/gridsheet/api/library-archive?file=${pdfFileId}`, {
        headers: testViewerHeader(staffViewer),
      });
      assert.equal(pdfDownload.status, 200);
      assert.equal(pdfDownload.headers.get('content-type'), 'application/pdf');

      // 生产云表必须和浏览器使用相同的成功标记、关联工作簿和版本。
      const gridRoot = '/yunzhun-workbench/app/gridsheet';
      const sheetHeaders = testViewerHeader(staffViewer);
      for (const suffix of ['/d/demo', '/d/demo/']) {
        const page = await fetch(mainUrl + gridRoot + suffix, { headers: sheetHeaders });
        assert.equal(page.status, 200);
        const paths = [...(await page.text()).matchAll(/(?:src|href)="([^"]+)"/g)]
          .map(([, path]) => new URL(path, page.url).pathname);
        assert.ok(paths.includes(gridRoot + '/yz-adapter.js'));
        assert.ok(paths.some(path => path.startsWith(gridRoot + '/assets/') && path.endsWith('.js')));
      }
      const gridGet = async path => {
        const result = await reqJson(mainUrl, gridRoot + '/api/' + path, { headers: sheetHeaders });
        assert.equal(result.status, 200);
        assert.equal(result.data.ok, true);
        return result.data;
      };
      const snapshot = () => gridGet('documents/demo/workbook?view=identity');
      const bookBefore = await snapshot();
      const syncStatus = await gridGet('sync/status');
      assert.equal(syncStatus.enabled, true);
      assert.equal(syncStatus.hasDocument, true);
      assert.equal(syncStatus.documentId, 'demo');
      assert.equal(syncStatus.revision, bookBefore.revision);
      const originalVersion = { documentId: syncStatus.documentId, baseRevision: bookBefore.revision };
      const sync1 = await reqJson(mainUrl, '/app/gridsheet/api/sync', {
        method: 'POST',
        headers: sheetHeaders,
        body: originalVersion,
      });
      assert.equal(sync1.status, 200);
      assert.equal(sync1.data.ok, true);
      assert.equal(sync1.data.stats.added, 2);
      const stale = await reqJson(mainUrl, gridRoot + '/api/sync', {
        method: 'POST', headers: sheetHeaders, body: originalVersion,
      });
      assert.equal(stale.status, 409);
      assert.match(stale.data.error.message, /版本已变化/);
      const synced = await snapshot();
      assert.equal(synced.revision, sync1.data.revision);
      assert.equal((await gridGet('sync/status')).revision, synced.revision);
      assert.deepEqual(synced.oaRows.map(row => row.ref).sort(), [...initialLibNos].sort());
      for (const sheetId of ['sheet-1', 'sheet-seq']) {
        const sheet = synced.payload.sheets.find(s => s.id === sheetId);
        const refs = Object.entries(sheet.cells).filter(([pos, cell]) => pos.endsWith(':0') && cell.v).map(([, cell]) => cell.v);
        assert.deepEqual(refs.sort(), [...initialLibNos].sort());
      }

      const sync2 = await reqJson(mainUrl, '/app/gridsheet/api/sync', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: { documentId: 'demo', baseRevision: sync1.data.revision },
      });
      assert.equal(sync2.status, 200);
      assert.equal(sync2.data.ok, true);
      assert.equal(sync2.data.stats.added, 0, '重复同步云表绝不重复造行');

      // ======================================================================
      // 5. 验收项五：实验上机完成 -> 签署快照冻结 -> 换模板换章重开不变 -> 单据链接不越权
      // ======================================================================
      // 实验台提交两个拆份样本的上机合格结果（使 loadJudge 确认合格 2 份）
      const labForLoad = (await reqJson(mainUrl, '/app/lab-oa/api/state', { headers: testViewerHeader(labOpViewer) })).data;
      const nextLoad = structuredClone(labForLoad.state);
      nextLoad.OID = labOrderId;
      nextLoad.ORD[labOrderId].load = { lop: '实验员小王', lochk: '审核人老李', lopdate: '2026-12-29', ldate: '2026-12-29' };
      for (const sm of nextLoad.SAMPLES.filter((s) => s.oid === labOrderId && !s.loadExcluded)) {
        sm.st.load = { state: '已提交', by: '实验员小王', at: '2026-12-29 15:00' };
        nextLoad.D[sm.id] = { ...(nextLoad.D[sm.id] || {}), load: { onmachine: '是', emul: '1', qc2: '合格', ldate: '2026-12-29' } };
      }
      const saveLoadRes = await reqJson(mainUrl, '/app/lab-oa/api/state', {
        method: 'POST',
        headers: testViewerHeader(labOpViewer),
        body: { baseState: labForLoad.state, state: nextLoad },
      });
      assert.equal(saveLoadRes.status, 200);

      // 销售保存签名与电话，内勤保存公司电子章
      const sigPng = await makePngDataUrl({ drawInk: true });
      const sealPng = await makePngDataUrl({ width: 80, height: 80, drawInk: true });
      await reqJson(mainUrl, '/app/sales/api/my-signature', {
        method: 'POST',
        headers: testViewerHeader(salesViewer),
        body: { sellerId: salesAcc.id, revision: 1, phone: '13600008888', signature: sigPng },
      });
      await reqJson(mainUrl, '/app/staff-desk/api/templates', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: { key: 'companySeal', revision: 0, value: sealPng },
      });

      // 销售确认报价并发起签署（2 份 × 6,000 元 = 12,000 元）
      const quoteRes = await reqJson(mainUrl, `/app/sales/api/orders/${mainOrderId}/confirm-quote`, {
        method: 'POST',
        headers: testViewerHeader(salesViewer),
        body: { orderNo: mainOrderNo, unitPrice: '6000' },
      });
      assert.equal(quoteRes.status, 200);

      const signIssue = await reqJson(mainUrl, `/app/sales/api/orders/${mainOrderId}/sign-link`, {
        method: 'POST',
        headers: testViewerHeader(salesViewer),
        body: { orderNo: mainOrderNo },
      });
      assert.equal(signIssue.status, 200);
      assert.ok(signIssue.data.url.startsWith(`${portalUrl}/?sign=`), '签认链接必须指向独立客户页端口');
      const signKey = new URL(signIssue.data.url).searchParams.get('sign');
      assert.ok(/^[a-f0-9]{64}$/.test(signKey), '签认凭证格式错误');
      const issuedVersion = signIssue.data.version;

      // 销售刷新后直接重发首发链接。仅比较布尔值，避免失败日志输出签认凭证或签章。
      const displayHeaders = (viewer) => ({ ...testViewerHeader(viewer), 'X-Report-View': 'display' });
      const readSignOrder = async (path, headers) => {
        const { status, data } = await reqJson(mainUrl, path, { headers });
        assert.equal(status, 200);
        const order = data.orders.find((o) => o.id === mainOrderId);
        assert.ok(order, '列表应包含已签发的主单');
        const { sign } = order;
        assert.ok(sign?.token === undefined && sign?.code === undefined && order.signCode === undefined, '列表不得暴露原始签认凭证');
        for (const doc of [sign, sign?.draft, sign?.snapshot, ...(order.signedVersions || [])]) {
          assert.ok(!doc?.sellerSignature && !doc?.companySeal && !doc?.signature, '列表不得暴露销售签名、公司章或客户签名');
        }
        return order;
      };
      const pendingOrder = await readSignOrder('/app/sales/api/orders', displayHeaders(salesViewer));
      assert.ok(pendingOrder.signLink === signIssue.data.url, '本人销售刷新后应获得与首发完全一致的独立客户页链接');

      // 仅通过请求头模拟公网网关，工作台与独立客户页请求均发往本机回环端口。
      const forwarded = { 'x-forwarded-host': 'artifact.catsco.cc', 'x-forwarded-proto': 'https' };
      const mountedOrder = await readSignOrder('/yunzhun-workbench/app/sales/api/orders', {
        ...displayHeaders(salesViewer), ...forwarded,
      });
      assert.ok(mountedOrder.signLink === `https://artifact.catsco.cc/yunzhun-portal/?sign=${signKey}`, '公网工作台应映射到独立客户页并沿用首发凭证');
      const mountedPreview = await reqJson(portalUrl, '/yunzhun-portal/api/project-sign', {
        headers: { ...forwarded, 'x-view-token': signKey },
      });
      assert.equal(mountedPreview.status, 200);
      assert.ok(mountedPreview.data.canSign && mountedPreview.data.version === issuedVersion, '独立客户页应可签署首发版本');

      const staffOrder = await readSignOrder('/app/staff-desk/api/orders', testViewerHeader(staffViewer));
      assert.ok(!staffOrder.signLink, '内勤不得获得客户签署入口');
      const otherSales = await reqJson(mainUrl, '/app/sales/api/orders', { headers: displayHeaders(trialGuest) });
      assert.equal(otherSales.status, 200);
      assert.ok(!otherSales.data.orders.some((o) => o.id === mainOrderId) && !JSON.stringify(otherSales.data).includes(signKey), '其他销售不得获得该订单或签署入口');

      // 校验单据签认 key 不能用于访问客户订单列表或余额
      const signTokenTryOrders = await reqJson(portalUrl, '/api/orders', {
        headers: { 'x-view-token': signKey },
      });
      assert.equal(signTokenTryOrders.status, 401, '签认单据凭证绝不可越权查看客户订单列表或余额');

      // 校验销售本人浏览器代签被 403 拦截
      const customerHandwriting = await makePngDataUrl({ width: 180, height: 70, drawInk: true });
      const salesSpoofSign = await reqJson(portalUrl, '/api/project-sign', {
        method: 'POST',
        headers: { ...testViewerHeader(salesViewer), 'x-view-token': signKey },
        body: { version: issuedVersion, signer: '林老师', signature: customerHandwriting, agreed: true },
      });
      assert.equal(salesSpoofSign.status, 403);

      // 客户在独立客户页端口正式手写签署
      const doSign = await reqJson(portalUrl, '/api/project-sign', {
        method: 'POST',
        headers: { 'x-view-token': signKey },
        body: { version: issuedVersion, signer: '林老师', signature: customerHandwriting, agreed: true },
      });
      assert.equal(doSign.status, 200);
      assert.equal(doSign.data.document.total, 12000);
      assert.equal(doSign.data.document.kit, salesOrderView.data.kit);
      assert.equal(doSign.data.document.serviceType, salesOrderView.serviceType);
      const signedOrder = await readSignOrder('/app/sales/api/orders', displayHeaders(salesViewer));
      assert.ok(signedOrder.signed && !signedOrder.signLink, '客户签认后本人销售列表不再返回待签链接');

      // 重试第二次签署返回 409
      const replaySign = await reqJson(portalUrl, '/api/project-sign', {
        method: 'POST',
        headers: { 'x-view-token': signKey },
        body: { version: issuedVersion, signer: '林老师', signature: customerHandwriting, agreed: true },
      });
      assert.equal(replaySign.status, 409);

      // 内勤更换确认单模板说明与公司电子章后，重新打开旧签认单，原文与章必须保持冻结不变
      const newSealPng = await makePngDataUrl({ width: 90, height: 90, drawInk: false });
      await reqJson(mainUrl, '/app/staff-desk/api/templates', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: { key: 'confirmation', revision: 1, value: { title: '新版标题不应影响旧单', note: '新版说明' } },
      });
      await reqJson(mainUrl, '/app/staff-desk/api/templates', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: { key: 'companySeal', revision: 2, value: newSealPng },
      });

      const reopenSigned = await reqJson(mainUrl, '/app/customer-portal/api/project-sign', {
        headers: { 'x-view-token': signKey },
      });
      assert.equal(reopenSigned.status, 200);
      assert.equal(reopenSigned.data.document.total, 12000);
      assert.equal(reopenSigned.data.document.companySeal, sealPng, '签后原件必须保留签发时的旧电子章');
      assert.equal(reopenSigned.data.document.confirmationTemplate.title, '检测/分析服务项目确认单', '签后原件不受新模板覆盖');

      // 实验员确认样本实际收样入库（确认开工日已同步至业务单以满足提成核算条件）
      const settleInit = await reqJson(mainUrl, '/app/staff-desk/api/settlement', { headers: testViewerHeader(staffViewer) });
      assert.equal(settleInit.status, 200);
      let finRev = settleInit.data.revision;

      // ======================================================================
      // 6. 验收项六（交接书第 04 节对账）：12,000 元项目票 + 5,000 直收 + 7,000 代收 + 6,860 结算票与转回（损耗 140，提成 420）
      // ======================================================================
      const today = settleInit.data.today;

      // 6.1 建代收合作方「禾川代收科技」
      const addPartner = await reqJson(mainUrl, '/app/staff-desk/api/settlement/partner', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: {
          requestId: 'fin-partner-01',
          revision: finRev,
          partner: { name: '禾川代收科技', taxNo: '91440101MA99PARTNR', contact: '赵财务', contactInfo: '13700001111', terms: '代收扣费' },
        },
      });
      assert.equal(addPartner.status, 200);
      const partnerId = addPartner.data.id;
      finRev++;

      // 6.2 开项目发票 12,000 元（附发票凭证图片）
      const invPhoto = await makePngDataUrl({ width: 100, height: 60, drawInk: true });
      const postInv = await reqJson(mainUrl, '/app/staff-desk/api/settlement/invoice', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: {
          requestId: 'fin-inv-12000',
          revision: finRev,
          customerId: tempCust.id,
          at: today,
          amount: 12000,
          issuerType: 'self',
          issuer: '云准',
          title: '东湖医学院',
          taxCategory: '研发和技术服务',
          invNo: 'FP-20261229-001',
          invoiceImage: invPhoto,
        },
      });
      assert.equal(postInv.status, 200);
      const projectInvoiceId = postInv.data.id;
      finRev++;

      // 6.3 记客户直收 5,000 元（并重放同一 requestId 验证幂等不重复入账）
      const payDirectBody = {
        requestId: 'fin-pay-direct-5000',
        revision: finRev,
        customerId: tempCust.id,
        at: today,
        amount: 5000,
        channel: 'direct',
        method: '银行转账',
      };
      const pay1 = await reqJson(mainUrl, '/app/staff-desk/api/settlement/payment', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: payDirectBody,
      });
      const pay1Replay = await reqJson(mainUrl, '/app/staff-desk/api/settlement/payment', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: payDirectBody,
      });
      assert.equal(pay1.status, 200);
      assert.equal(pay1Replay.status, 200);
      assert.equal(pay1Replay.data.replayed, true, '重放同一回款请求必须幂等返回原凭据');
      assert.equal(pay1.data.id, pay1Replay.data.id);
      finRev++;

      // 6.4 记代收方代收 7,000 元
      const payAgency = await reqJson(mainUrl, '/app/staff-desk/api/settlement/payment', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: {
          requestId: 'fin-pay-agency-7000',
          revision: finRev,
          customerId: tempCust.id,
          at: today,
          amount: 7000,
          channel: 'agency',
          partnerId,
          agent: '禾川代收科技',
          method: '第三方代收',
        },
      });
      assert.equal(payAgency.status, 200);
      const agencyPaymentId = payAgency.data.id;
      finRev++;

      // 6.5 云准向代收方开具结算票 6,860 元
      const collInv = await reqJson(mainUrl, '/app/staff-desk/api/settlement/collection-invoice', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: {
          requestId: 'fin-collinv-6860',
          revision: finRev,
          customerId: tempCust.id,
          paymentId: agencyPaymentId,
          at: today,
          amount: 6860,
          invNo: 'FP-COLL-6860',
          taxCategory: '研发和技术服务',
        },
      });
      assert.equal(collInv.status, 200);
      finRev++;

      // 6.6 代收方实际转回 6,860 元并结清（损耗 140 元）
      const transferRes = await reqJson(mainUrl, '/app/staff-desk/api/settlement/transfer', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: {
          requestId: 'fin-transfer-6860',
          revision: finRev,
          customerId: tempCust.id,
          paymentId: agencyPaymentId,
          at: today,
          amount: 6860,
          transferMode: 'settle',
        },
      });
      assert.equal(transferRes.status, 200);

      // 重启服务后做终极对账（对照交接书第 04 节表格：12,000 / 12,000 / 12,000 / 11,860 / 140 / 420）
      await wb.close();
      booted = await bootInstance();
      wb = booted.instance;
      mainUrl = booted.mainUrl;
      photoUrl = booted.photoUrl;
      portalUrl = booted.portalUrl;

      const finalBook = (await reqJson(mainUrl, '/app/staff-desk/api/settlement', { headers: testViewerHeader(staffViewer) })).data;
      const clientSummary = finalBook.clients.find((c) => c.customerId === tempCust.id);
      assert.equal(clientSummary.actualIncome, 12000, '已签项目 = 12,000 元');
      assert.equal(clientSummary.issued, 12000, '项目开票 = 12,000 元');
      assert.equal(clientSummary.received, 12000, '客户付款 = 12,000 元');
      assert.equal(clientSummary.tailUnpaid, 0, '客户还需支付 = 0 元');
      assert.equal(clientSummary.bookUnpaid, 0, '账面未结 = 0 元');
      assert.equal(clientSummary.netReceived, 11860, '公司实际到账 = 11,860 元');
      assert.equal(clientSummary.agencyFee, 140, '代收损耗 = 140 元');
      assert.equal(clientSummary.agencyDue, 0, '代收待转回 = 0 元');

      const commRes = (await reqJson(mainUrl, '/app/staff-desk/api/settlement/commissions', { headers: testViewerHeader(staffViewer) })).data;
      assert.equal(commRes.items.length, 2, '直收 5000 与代收 7000 各生成一条提成明细');
      const totalEstimate = commRes.items.reduce((sum, item) => sum + item.estimate, 0);
      assert.equal(totalEstimate, 420, '两笔按 3.5% 计算预计提成合计 175 + 245 = 420 元');

      // 内勤执行提成审核确认 approve，随后销售端查询本人提成
      const approveComm = await reqJson(mainUrl, '/app/staff-desk/api/settlement/review', {
        method: 'POST',
        headers: testViewerHeader(staffViewer),
        body: {
          requestId: 'fin-comm-approve-420',
          revision: commRes.revision,
          operation: 'approve',
          ids: commRes.items.map((i) => i.id),
        },
      });
      assert.equal(approveComm.status, 200);

      const salesMineComm = (await reqJson(mainUrl, '/app/sales/api/settlement/mine', { headers: testViewerHeader(salesViewer) })).data;
      const confirmedTotal = salesMineComm.items
        .filter((item) => item.status === 'confirmed')
        .reduce((sum, item) => sum + item.estimate, 0);
      assert.equal(confirmedTotal, 420, '审核确认后销售本人可查到 420 元已核提成');

      // 验证重启后发票凭证原件、客户签认原件、实验照片原件均能完整读取
      const invImgFetch = await fetch(`${mainUrl}/app/staff-desk/api/settlement/invoice-image/${projectInvoiceId}`, {
        headers: testViewerHeader(staffViewer),
      });
      assert.equal(invImgFetch.status, 200);
      assert.equal(invImgFetch.headers.get('content-type'), 'image/png');

      // ======================================================================
      // 7. 空库灾难备份与恢复实测（交接书第 06/07 节硬性要求：DROP 空库后恢复，账本与全部原件 100% 可打开）
      // ======================================================================
      const { execFileSync } = await import('node:child_process');
      const dumpFile = join(tmpDir, 'disaster-recovery.dump');
      const backupStorageDir = join(tmpDir, 'backup-storage-copy');

      await wb.close();
      wb = null;

      execFileSync('pg_dump', ['-Fc', TEST_DB_URL, '-f', dumpFile]);
      fs.cpSync(join(tmpDir, 'storage'), backupStorageDir, { recursive: true });

      // 模拟毁灭性灾难：彻底清空数据库 yz schema 与本地 storage 目录
      const cleanBoot = await bootInstance();
      await cleanBoot.instance.pool.query('DROP SCHEMA IF EXISTS yz CASCADE');
      await cleanBoot.instance.close();
      fs.rmSync(join(tmpDir, 'storage'), { recursive: true, force: true });

      // 从备份恢复数据库与 storage 原件目录
      execFileSync('pg_restore', ['-d', TEST_DB_URL, dumpFile]);
      fs.cpSync(backupStorageDir, join(tmpDir, 'storage'), { recursive: true });

      // 重新拉起生产宿主，验证财务总账、提成、签认原件、发票图片、外部库检 PDF 100% 恢复如初
      booted = await bootInstance();
      wb = booted.instance;
      mainUrl = booted.mainUrl;
      portalUrl = booted.portalUrl;

      const restoredBook = (await reqJson(mainUrl, '/app/staff-desk/api/settlement', { headers: testViewerHeader(staffViewer) })).data;
      assert.deepEqual(await readAudits(), audits, '撤权、重启和恢复后仍保留双方真实账号');
      const restoredClient = restoredBook.clients.find((c) => c.customerId === tempCust.id);
      assert.equal(restoredClient.actualIncome, 12000);
      assert.equal(restoredClient.netReceived, 11860);
      assert.equal(restoredClient.agencyFee, 140);

      const restoredSign = await reqJson(portalUrl, '/api/project-sign', {
        headers: { 'x-view-token': signKey },
      });
      assert.equal(restoredSign.status, 200);
      assert.equal(restoredSign.data.document.total, 12000);

      const restoredInvImg = await fetch(`${mainUrl}/app/staff-desk/api/settlement/invoice-image/${projectInvoiceId}`, {
        headers: testViewerHeader(staffViewer),
      });
      assert.equal(restoredInvImg.status, 200);

      const restoredPdf = await fetch(`${mainUrl}/app/gridsheet/api/library-archive?file=${pdfFileId}`, {
        headers: testViewerHeader(staffViewer),
      });
      assert.equal(restoredPdf.status, 200);
      assert.equal(restoredPdf.headers.get('content-type'), 'application/pdf');

      const blankIntake = await reqJson(mainUrl, '/app/sales/api/intake', {
        method: 'POST', headers: salesHeaders,
        body: { customerId: tempCust.id, requestId: 'optional-names', count: 3, names: ['', 'B'] },
      });
      assert.equal(blankIntake.status, 200);
      const lookup = await reqJson(portalUrl, '/api/lookup', { method: 'POST', body: { code: tempCustWithCode.code } });
      const confirmed = await reqJson(portalUrl, '/api/intake/confirm', {
        method: 'POST', headers: { 'x-view-token': lookup.data.token }, body: { id: blankIntake.data.id },
      });
      assert.equal(confirmed.status, 200);
      const latest = await reqJson(mainUrl, '/app/lab-oa/api/state', { headers: operatorHeaders });
      const added = latest.data.state.ORDERS.find(o => o.sourceOrderId === confirmed.data.orderId);
      assert.deepEqual(latest.data.state.SAMPLES.filter(s => s.oid === added.id).map(s => s.name), ['', 'B', '']);
    } finally {
      if (wb) await wb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);
