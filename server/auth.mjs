import fs from 'node:fs';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';

const AUTH_CACHE_TTL_MS = 60 * 1000;
const PHOTO_CODE_TTL_MS = 10 * 60 * 1000;
const PHOTO_SESSION_TTL_SEC = 90 * 24 * 3600;
const CUSTOMER_SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export const VALID_ROLES = ['admin', 'staff', 'sales', 'lab', 'reviewer'];

export const DEFAULT_PERMISSIONS_BY_ROLE = {
  admin: {
    canReadFinance: true,
    canWriteFinance: true,
    canReassignFinance: true,
    canManageTemplates: true,
    canReadArchive: true,
    canWriteArchive: true,
    canReadRegister: true,
    canWriteRegister: true,
    canReadRecords: true,
    canWriteRecords: true,
  },
  staff: {
    canReadFinance: true,
    canWriteFinance: true,
    canReassignFinance: false,
    canManageTemplates: true,
    canReadArchive: true,
    canWriteArchive: true,
    canReadRegister: true,
    canWriteRegister: true,
    canReadRecords: true,
    canWriteRecords: true,
  },
  lab: {
    canReadArchive: true,
    canWriteArchive: true,
    canReadRegister: true,
    canWriteRegister: true,
    canReadRecords: true,
    canWriteRecords: true,
  },
  reviewer: {
    canReadArchive: true,
    canWriteArchive: true,
    canReadRegister: true,
    canWriteRegister: true,
    canReadRecords: true,
    canWriteRecords: true,
  },
};

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

export function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function clientMeta(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return {
    ip: xff || req.socket?.remoteAddress || '',
    ua: String(req.headers['user-agent'] || '').slice(0, 400),
  };
}

export function createAuthManager(pool, {
  appId = 'yunzhun-workbench',
  photoAppId = 'yunzhun-lab-photos',
  gatewayOrigin = process.env.ARTIFACT_GATEWAY || 'https://artifact.catsco.cc',
  bootstrapAdminUids = (process.env.BOOTSTRAP_ADMIN_UIDS || '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0),
  bootstrapTokenPath = null,
  allowLoopbackTestHeaders = process.env.YZ_ALLOW_LOOPBACK_TEST_AUTH === '1',
} = {}) {
  const gateway = gatewayOrigin.replace(/\/$/, '');
  const gatewayCache = new Map();

  async function logAudit(eventType, { actorRole = null, actorId = null, targetType = null, targetId = null, req = null, detail = {} } = {}) {
    const meta = req ? clientMeta(req) : { ip: '', ua: '' };
    try {
      await pool.query(
        `INSERT INTO yz.security_audit_logs (event_type, actor_role, actor_id, target_type, target_id, client_ip, user_agent, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
        [eventType, actorRole, actorId, targetType, targetId, meta.ip, meta.ua, JSON.stringify(detail || {})]
      );
    } catch (err) {
      console.error('[audit-log-error]', err.message);
    }
  }

  /**
   * 调用 CatsCo Artifact Gateway /_gateway/me 核验访问者真实身份
   */
  async function resolveGatewayIdentity(req, targetAppId = appId) {
    // 仅在自动化本地回归测试显式开启 YZ_ALLOW_LOOPBACK_TEST_AUTH=1 且来源为 127.0.0.1 时允许模拟头
    if (allowLoopbackTestHeaders && req.headers['x-yz-test-viewer']) {
      const addr = req.socket?.remoteAddress || '';
      if (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1') {
        try {
          const parsed = JSON.parse(Buffer.from(String(req.headers['x-yz-test-viewer']), 'base64').toString('utf8'));
          if (parsed?.id) {
            return {
              authenticated: true,
              viewerId: String(parsed.id),
              uid: parsed.uid != null ? Number(parsed.uid) : null,
              username: String(parsed.username || parsed.id),
            };
          }
        } catch {}
      }
    }

    const cookie = String(req.headers.cookie || '');
    const authz = String(req.headers.authorization || '');
    if (!cookie && !authz) {
      return { authenticated: false, viewerId: '', uid: null, username: '' };
    }

    const cacheKey = sha256Hex(`${targetAppId}|${cookie}|${authz}`);
    const now = Date.now();
    const cached = gatewayCache.get(cacheKey);
    if (cached && cached.until > now) {
      return cached.value;
    }

    try {
      const res = await fetch(`${gateway}/_gateway/me?app=${encodeURIComponent(targetAppId)}`, {
        headers: { cookie, authorization: authz },
        signal: AbortSignal.timeout(6000),
      });
      const body = await res.json();
      const value =
        res.ok && body?.authenticated && body?.viewer?.id
          ? {
              authenticated: true,
              viewerId: String(body.viewer.id),
              uid: body.viewer.uid != null && Number.isFinite(Number(body.viewer.uid)) ? Number(body.viewer.uid) : null,
              username: String(body.viewer.username || body.viewer.uid || 'CatsCo 用户').trim(),
            }
          : { authenticated: false, viewerId: '', uid: null, username: '' };

      if (gatewayCache.size > 500) {
        for (const [k, v] of gatewayCache) if (v.until <= now) gatewayCache.delete(k);
      }
      gatewayCache.set(cacheKey, { value, until: now + AUTH_CACHE_TTL_MS });
      return value;
    } catch (err) {
      // 网关瞬时抖动时，对刚刚验证通过的会话短暂宽限 60 秒
      if (cached?.value?.authenticated) {
        gatewayCache.set(cacheKey, { value: cached.value, until: now + 60_000 });
        return cached.value;
      }
      return { authenticated: false, viewerId: '', uid: null, username: '', gatewayError: true };
    }
  }

  async function isTrialAutoApproveEnabled() {
    try {
      const r = await pool.query("SELECT value FROM yz.system_settings WHERE key = 'trial_auto_approve'");
      return r.rows[0]?.value === true;
    } catch {
      return false;
    }
  }

  async function setTrialAutoApprove(enabled, adminAccount, req = null) {
    const flag = Boolean(enabled);
    await pool.query(
      `INSERT INTO yz.system_settings (key, value, updated_by, updated_at)
       VALUES ('trial_auto_approve', $1::jsonb, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [JSON.stringify(flag), adminAccount?.id || null]
    );
    await logAudit('trial_auto_approve_toggled', {
      actorRole: 'admin',
      actorId: adminAccount?.id || null,
      req,
      detail: { enabled: flag },
    });
    return flag;
  }

  const TRIAL_DEFAULT_ROLES = ['staff', 'sales', 'lab', 'reviewer'];

  /**
   * 同步/获取数据库中的员工账号；若命中预设超管 UID（如 85），自动激活并赋予 admin 全权限；
   * 若超管开启了「测试期免审批自动放行」，则新登录或未分配角色的待审批员工自动激活业务体验角色（不含 admin）。
   */
  async function resolveStaffAccount(req, targetAppId = appId) {
    const gw = await resolveGatewayIdentity(req, targetAppId);
    if (!gw.authenticated || !gw.viewerId) {
      return { authenticated: false, gatewayError: Boolean(gw.gatewayError), account: null };
    }

    const isBootstrapAdmin = gw.uid != null && bootstrapAdminUids.includes(Number(gw.uid));
    const trialAutoApprove = !isBootstrapAdmin ? await isTrialAutoApproveEnabled() : false;
    let res = await pool.query('SELECT * FROM yz.accounts WHERE catsco_viewer_id = $1', [gw.viewerId]);

    // 若同一个自然人在主入口和拍照入口产生不同的 app-scoped viewer.id，按非空 catsco_uid 归并到同一员工账号
    if (!res.rows.length && gw.uid != null) {
      res = await pool.query('SELECT * FROM yz.accounts WHERE catsco_uid = $1 ORDER BY created_at ASC LIMIT 1', [gw.uid]);
    }

    let row = res.rows[0];
    if (!row) {
      const id = randomUUID();
      const status = isBootstrapAdmin || trialAutoApprove ? 'active' : 'pending';
      const roles = isBootstrapAdmin
        ? ['admin', 'staff', 'sales', 'lab', 'reviewer']
        : trialAutoApprove
          ? TRIAL_DEFAULT_ROLES
          : [];
      const permissions = isBootstrapAdmin
        ? DEFAULT_PERMISSIONS_BY_ROLE.admin
        : trialAutoApprove
          ? DEFAULT_PERMISSIONS_BY_ROLE.staff
          : {};
      const inserted = await pool.query(
        `INSERT INTO yz.accounts (id, catsco_viewer_id, catsco_uid, username, display_name, status, roles, permissions, last_seen_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::jsonb, now())
         RETURNING *`,
        [id, gw.viewerId, gw.uid, gw.username, gw.username, status, roles, JSON.stringify(permissions)]
      );
      row = inserted.rows[0];
      if (isBootstrapAdmin) {
        await logAudit('bootstrap_admin_auto_activated', { actorRole: 'admin', actorId: row.id, req, detail: { uid: gw.uid, username: gw.username } });
      } else if (trialAutoApprove) {
        await logAudit('trial_user_auto_approved', { actorRole: 'system', actorId: row.id, req, detail: { uid: gw.uid, username: gw.username } });
      }
    } else {
      // 更新最后在线时间，若命中预设超管 UID 但尚未激活则自动提权激活
      if (isBootstrapAdmin && (row.status !== 'active' || !(row.roles || []).includes('admin'))) {
        const mergedRoles = [...new Set([...(row.roles || []), 'admin', 'staff', 'sales', 'lab', 'reviewer'])];
        const mergedPerms = { ...DEFAULT_PERMISSIONS_BY_ROLE.admin, ...(row.permissions || {}) };
        const updated = await pool.query(
          `UPDATE yz.accounts SET
             catsco_uid = COALESCE($2, catsco_uid),
             username = CASE WHEN $3 <> '' THEN $3 ELSE username END,
             status = 'active',
             roles = $4::text[],
             permissions = $5::jsonb,
             last_seen_at = now(),
             updated_at = now()
           WHERE id = $1 RETURNING *`,
          [row.id, gw.uid, gw.username, mergedRoles, JSON.stringify(mergedPerms)]
        );
        row = updated.rows[0];
      } else if (trialAutoApprove && row.status === 'pending' && (!row.roles || row.roles.length === 0)) {
        // 测试期开启免审批后，此前已处于「待审批」且未分配过角色的员工刷新页面即可自动放行（已被停用 disabled 的账号绝不自动解封）
        const updated = await pool.query(
          `UPDATE yz.accounts SET
             catsco_uid = COALESCE($2, catsco_uid),
             username = CASE WHEN $3 <> '' THEN $3 ELSE username END,
             status = 'active',
             roles = $4::text[],
             permissions = $5::jsonb,
             last_seen_at = now(),
             updated_at = now()
           WHERE id = $1 RETURNING *`,
          [row.id, gw.uid, gw.username, TRIAL_DEFAULT_ROLES, JSON.stringify(DEFAULT_PERMISSIONS_BY_ROLE.staff)]
        );
        row = updated.rows[0];
        await logAudit('trial_pending_user_auto_approved', { actorRole: 'system', actorId: row.id, req, detail: { uid: gw.uid, username: gw.username } });
      } else {
        await pool.query(
          `UPDATE yz.accounts SET
             catsco_uid = COALESCE($2, catsco_uid),
             username = CASE WHEN $3 <> '' THEN $3 ELSE username END,
             last_seen_at = now()
           WHERE id = $1`,
          [row.id, gw.uid, gw.username]
        );
      }
    }

    const account = formatAccount(row);
    return { authenticated: true, gateway: gw, account };
  }

  function formatAccount(row) {
    const roles = Array.isArray(row.roles) ? row.roles : [];
    const isAdmin = roles.includes('admin');
    const rawPerms = row.permissions || {};
    const hasStaff = isAdmin || roles.includes('staff');
    const hasLab = isAdmin || roles.includes('lab') || roles.includes('reviewer');
    const permissions = {
      canReadFinance: isAdmin ? true : Boolean(rawPerms.canReadFinance ?? hasStaff),
      canWriteFinance: isAdmin ? true : Boolean(rawPerms.canWriteFinance ?? hasStaff),
      canReassignFinance: isAdmin ? true : Boolean(rawPerms.canReassignFinance ?? false),
      canManageTemplates: isAdmin ? true : Boolean(rawPerms.canManageTemplates ?? hasStaff),
      canReadArchive: isAdmin ? true : Boolean(rawPerms.canReadArchive ?? (hasStaff || hasLab)),
      canWriteArchive: isAdmin ? true : Boolean(rawPerms.canWriteArchive ?? (hasStaff || hasLab)),
      canReadRegister: isAdmin ? true : Boolean(rawPerms.canReadRegister ?? (hasStaff || hasLab)),
      canWriteRegister: isAdmin ? true : Boolean(rawPerms.canWriteRegister ?? (hasStaff || hasLab)),
      canReadRecords: isAdmin ? true : Boolean(rawPerms.canReadRecords ?? (hasStaff || hasLab)),
      canWriteRecords: isAdmin ? true : Boolean(rawPerms.canWriteRecords ?? (hasStaff || hasLab)),
    };
    return {
      id: String(row.id),
      catscoViewerId: row.catsco_viewer_id,
      uid: row.catsco_uid != null ? Number(row.catsco_uid) : null,
      username: row.username || '',
      displayName: row.display_name || row.username || '员工',
      status: row.status,
      roles,
      isAdmin,
      permissions,
      phone: row.phone || '',
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
    };
  }

  /**
   * 一次性超管认领口令核验（仅当库中尚无任何 active admin 时可用）
   */
  async function claimBootstrapAdmin(account, suppliedToken, req) {
    if (!bootstrapTokenPath || !fs.existsSync(bootstrapTokenPath)) {
      throw new Error('初始化认领口令不存在或已被使用');
    }
    const adminCheck = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM yz.accounts WHERE status = 'active' AND 'admin' = ANY(roles)) AS has_admin`
    );
    if (adminCheck.rows[0].has_admin) {
      try { fs.rmSync(bootstrapTokenPath, { force: true }); } catch {}
      throw new Error('系统已存在超级管理员，初始化口令已失效');
    }
    const expected = fs.readFileSync(bootstrapTokenPath, 'utf8').trim();
    const actual = String(suppliedToken || '').trim();
    if (!expected || actual.length !== expected.length || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
      await logAudit('bootstrap_claim_failed', { actorId: account.id, req });
      throw new Error('初始化口令不正确');
    }
    const roles = ['admin', 'staff', 'sales', 'lab', 'reviewer'];
    await pool.query(
      `UPDATE yz.accounts SET status = 'active', roles = $2::text[], permissions = $3::jsonb, updated_at = now() WHERE id = $1`,
      [account.id, roles, JSON.stringify(DEFAULT_PERMISSIONS_BY_ROLE.admin)]
    );
    try { fs.rmSync(bootstrapTokenPath, { force: true }); } catch {}
    await logAudit('bootstrap_claim_succeeded', { actorRole: 'admin', actorId: account.id, req });
    return true;
  }

  /**
   * 查询某位销售被授权可见的既有客户 ID 集合（叠加其本人创建的客户）
   */
  async function getSalesCustomerIds(account, allCustomers = []) {
    if (account.isAdmin) {
      return allCustomers.filter((c) => !c.deletedAt && !c.disabled).map((c) => c.id);
    }
    const res = await pool.query('SELECT customer_id FROM yz.sales_customer_grants WHERE sales_account_id = $1', [
      account.id,
    ]);
    const granted = new Set(res.rows.map((r) => r.customer_id));
    for (const c of allCustomers) {
      if (!c.deletedAt && !c.disabled && c.createdById === account.id) {
        granted.add(c.id);
      }
    }
    return [...granted];
  }

  /**
   * 获取所有活跃的销售列表与实验员列表（动态提供给 reportDesk 与实验台 fields.js）
   */
  async function getActiveRoster() {
    const res = await pool.query(`SELECT * FROM yz.accounts WHERE status = 'active' ORDER BY created_at ASC`);
    const accounts = res.rows.map(formatAccount);
    const sellers = accounts
      .filter((a) => a.isAdmin || a.roles.includes('sales'))
      .map((a) => ({ id: a.id, name: a.displayName, phone: a.phone }));
    const labStaff = accounts
      .filter((a) => a.isAdmin || a.roles.includes('lab') || a.roles.includes('reviewer'))
      .map((a) => a.displayName);
    const reviewers = accounts
      .filter((a) => a.isAdmin || a.roles.includes('reviewer'))
      .map((a) => a.displayName);
    return { accounts, sellers, labStaff: [...new Set(labStaff)], reviewers: [...new Set(reviewers)] };
  }

  // --------------------------------------------------------------------------
  // 实验室手机拍照端双模鉴权（CatsCo 登录 或 6位一次性配对码换发的长效设备 Cookie）
  // --------------------------------------------------------------------------
  async function createPhotoPairingCode(account, deviceName = '实验室拍照手机', req = null) {
    if (account.status !== 'active' || (!account.isAdmin && !account.roles.includes('lab') && !account.roles.includes('reviewer'))) {
      throw new Error('仅已授权的实验员可生成拍照手机配对码');
    }
    const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    const rawCode = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
    const codeHash = sha256Hex(`pair:${rawCode}`);
    const expiresAt = new Date(Date.now() + PHOTO_CODE_TTL_MS);
    await pool.query(
      `INSERT INTO yz.photo_device_pairings (id, account_id, pair_code_hash, device_name, code_expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), account.id, codeHash, String(deviceName || '实验室拍照手机').trim().slice(0, 60), expiresAt.toISOString()]
    );
    await logAudit('photo_pair_code_created', { actorRole: 'lab', actorId: account.id, req });
    return { code: rawCode, expiresAt: expiresAt.toISOString() };
  }

  async function redeemPhotoPairingCode(rawCode, deviceLabel = '', req = null) {
    const clean = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length !== 6) throw new Error('请输入 6 位有效配对码');
    const codeHash = sha256Hex(`pair:${clean}`);
    const res = await pool.query(
      `SELECT p.*, a.status AS acc_status, a.roles AS acc_roles, a.display_name
       FROM yz.photo_device_pairings p
       JOIN yz.accounts a ON a.id = p.account_id
       WHERE p.pair_code_hash = $1 AND p.revoked_at IS NULL AND p.paired_at IS NULL AND p.code_expires_at > now()`,
      [codeHash]
    );
    if (!res.rows.length) throw new Error('配对码无效、已使用或已过期，请在电脑工作台重新生成');
    const row = res.rows[0];
    if (row.acc_status !== 'active') throw new Error('关联的实验员账号已停用');

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(`device:${rawToken}`);
    const sessionExpiresAt = new Date(Date.now() + PHOTO_SESSION_TTL_SEC * 1000);
    const finalName = String(deviceLabel || row.device_name || '实验室拍照手机').trim().slice(0, 60);

    await pool.query(
      `UPDATE yz.photo_device_pairings SET
         pair_code_hash = NULL,
         token_hash = $2,
         device_name = $3,
         paired_at = now(),
         last_used_at = now(),
         session_expires_at = $4
       WHERE id = $1`,
      [row.id, tokenHash, finalName, sessionExpiresAt.toISOString()]
    );
    await logAudit('photo_device_paired', { actorRole: 'lab', actorId: row.account_id, targetId: row.id, req, detail: { deviceName: finalName } });
    return {
      sessionToken: rawToken,
      maxAgeSec: PHOTO_SESSION_TTL_SEC,
      operatorName: row.display_name,
    };
  }

  async function resolvePhotoOperator(req) {
    // 模式 1：当前手机已经登录了 CatsCo 且具备 lab / reviewer / admin 权限
    const staffAuth = await resolveStaffAccount(req, photoAppId);
    if (
      staffAuth.authenticated &&
      staffAuth.account?.status === 'active' &&
      (staffAuth.account.isAdmin || staffAuth.account.roles.includes('lab') || staffAuth.account.roles.includes('reviewer'))
    ) {
      return { ok: true, mode: 'catsco', account: staffAuth.account };
    }

    // 模式 2：长效配对设备 Cookie `yz_photo_device`
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies.yz_photo_device;
    if (!rawToken) return { ok: false, account: null };
    const tokenHash = sha256Hex(`device:${rawToken}`);
    const res = await pool.query(
      `SELECT p.id AS pairing_id, a.*
       FROM yz.photo_device_pairings p
       JOIN yz.accounts a ON a.id = p.account_id
       WHERE p.token_hash = $1
         AND p.revoked_at IS NULL
         AND p.session_expires_at > now()
         AND a.status = 'active'`,
      [tokenHash]
    );
    if (!res.rows.length) return { ok: false, account: null };
    const account = formatAccount(res.rows[0]);
    if (!account.isAdmin && !account.roles.includes('lab') && !account.roles.includes('reviewer')) {
      return { ok: false, account: null };
    }
    await pool.query('UPDATE yz.photo_device_pairings SET last_used_at = now() WHERE id = $1', [res.rows[0].pairing_id]);
    return { ok: true, mode: 'device_cookie', account, pairingId: res.rows[0].pairing_id };
  }

  // --------------------------------------------------------------------------
  // 外部客户会话（8位专属码持久化会话）& 内部销售同浏览器禁代确认/代签防线
  // --------------------------------------------------------------------------
  async function createCustomerSession(customerId, req = null) {
    const rawToken = randomUUID();
    const tokenHash = sha256Hex(`cust:${rawToken}`);
    const meta = req ? clientMeta(req) : { ip: '', ua: '' };
    const expiresAt = new Date(Date.now() + CUSTOMER_SESSION_TTL_MS);
    await pool.query(
      `INSERT INTO yz.customer_sessions (token_hash, customer_id, created_ip, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [tokenHash, customerId, meta.ip, meta.ua, expiresAt.toISOString()]
    );
    return rawToken;
  }

  async function resolveCustomerSession(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const tokenHash = sha256Hex(`cust:${rawToken}`);
    const res = await pool.query(
      `SELECT customer_id FROM yz.customer_sessions WHERE token_hash = $1 AND expires_at > now()`,
      [tokenHash]
    );
    return res.rows[0]?.customer_id || null;
  }

  async function revokeCustomerSession(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return;
    const tokenHash = sha256Hex(`cust:${rawToken}`);
    await pool.query('DELETE FROM yz.customer_sessions WHERE token_hash = $1', [tokenHash]);
  }

  /**
   * 拦截已登录内部纯销售账号在同一浏览器代客户点击确认或手写签署（[P0-2] 加固防线）
   */
  async function assertNotLoggedInSalesActingAsCustomer(req, actionLabel, targetId = null) {
    const gw = await resolveGatewayIdentity(req, appId);
    if (!gw.authenticated || !gw.viewerId) return;
    const res = await pool.query(
      `SELECT id, roles, status, display_name FROM yz.accounts
       WHERE (catsco_viewer_id = $1 OR ($2::bigint IS NOT NULL AND catsco_uid = $2))
         AND status = 'active' LIMIT 1`,
      [gw.viewerId, gw.uid]
    );
    if (!res.rows.length) return;
    const acct = res.rows[0];
    const roles = acct.roles || [];
    // 若当前浏览器登录的是内部销售员工（即使同时有其他内部角色，销售也不应在同一浏览器替客户点确认/签字）
    if (roles.includes('sales')) {
      await logAudit('blocked_sales_acting_as_customer', {
        actorRole: 'sales',
        actorId: acct.id,
        targetId,
        req,
        detail: { action: actionLabel, displayName: acct.display_name },
      });
      const err = new Error(`检测到当前浏览器登录了内部销售账号（${acct.display_name}）。请将链接发送给客户本人操作，销售不可代确认或代签署。`);
      err.status = 403;
      throw err;
    }
  }

  return {
    logAudit,
    isTrialAutoApproveEnabled,
    setTrialAutoApprove,
    resolveGatewayIdentity,
    resolveStaffAccount,
    claimBootstrapAdmin,
    getSalesCustomerIds,
    getActiveRoster,
    createPhotoPairingCode,
    redeemPhotoPairingCode,
    resolvePhotoOperator,
    createCustomerSession,
    resolveCustomerSession,
    revokeCustomerSession,
    assertNotLoggedInSalesActingAsCustomer,
    formatAccount,
  };
}
