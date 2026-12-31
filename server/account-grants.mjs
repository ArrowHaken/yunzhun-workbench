import { DEFAULT_PERMISSIONS_BY_ROLE, VALID_ROLES } from './auth.mjs';

const editable = ['displayName', 'status', 'roles', 'permissions', 'customerIds'];
const visiblePermissions = ['canReadFinance', 'canWriteFinance', 'canReassignFinance', 'canManageTemplates', 'canWriteArchive', 'canWriteRegister'];
const isRecord = (value) => value && typeof value === 'object' && !Array.isArray(value);
const activeAdmin = (row) => row?.status === 'active' && row.roles.includes('admin');

function reject(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function validate(changes, legacy) {
  if (!Array.isArray(changes) || !changes.length) reject('请先修改成员授权');
  const ids = new Set();
  for (const change of changes) {
    if (!isRecord(change) || typeof change.id !== 'string' || !change.id || ids.has(change.id)) reject('成员无效或重复');
    ids.add(change.id);
    if (!legacy && (typeof change.version !== 'string' || !change.version)) reject('请刷新后核对成员版本');
    if (Object.keys(change).some(k => k !== 'id' && k !== 'version' && !editable.includes(k)) ||
        !editable.some(k => Object.hasOwn(change, k))) reject('请核对成员授权字段');
    if ('displayName' in change && (typeof change.displayName !== 'string' || !change.displayName.trim() ||
        [...change.displayName.trim()].length > 60 || /[\p{Cc}]/u.test(change.displayName))) reject('成员姓名须为 1 至 60 个字符');
    if ('status' in change && !['active', 'pending', 'disabled'].includes(change.status)) reject('成员状态无效');
    if ('roles' in change && (!Array.isArray(change.roles) || change.roles.some(r => !VALID_ROLES.includes(r)))) reject('成员角色无效');
    if ('permissions' in change) {
      const keys = legacy ? Object.keys(DEFAULT_PERMISSIONS_BY_ROLE.admin) : visiblePermissions;
      if (!isRecord(change.permissions) || Object.entries(change.permissions).some(([k, v]) => !keys.includes(k) || typeof v !== 'boolean')) {
        reject('成员权限无效');
      }
    }
    if ('customerIds' in change && (!Array.isArray(change.customerIds) ||
        change.customerIds.some(id => typeof id !== 'string' || !id || id.length > 80))) reject('客户授权格式无效');
  }
}

// 在同一个事务中按固定顺序锁定成员，再按整批变更的最终状态校验超管交接。
export async function updateAccountGrants(db, actorId, changes, { legacy = false } = {}) {
  validate(changes, legacy);
  const { rows } = await db.query(`SELECT id, display_name, status, roles, permissions, updated_at::text AS version
    FROM yz.accounts ORDER BY id FOR UPDATE`);
  const accounts = new Map(rows.map(row => [row.id, row]));
  if (!activeAdmin(accounts.get(actorId))) reject('成员管理权限已变更，请刷新', 403);
  const updated = changes.map(change => {
    const row = accounts.get(change.id);
    if (!row) reject('成员不存在，请刷新', 404);
    if ((!legacy || 'version' in change) && row.version !== change.version) reject('成员授权已有更新，请刷新后核对', 409);
    if ('displayName' in change) row.display_name = change.displayName.trim();
    if ('status' in change) row.status = change.status;
    if ('roles' in change) row.roles = [...new Set(change.roles)];
    if ('permissions' in change) row.permissions = { ...row.permissions, ...change.permissions };
    return { ...row, customerIds: change.customerIds };
  });
  if (!rows.some(activeAdmin)) reject('不能移除系统最后一个超级管理员权限', 409);

  let customers;
  if (updated.some(row => row.customerIds)) {
    const result = await db.query(`SELECT id, COALESCE(NULLIF(payload->>'createdById', ''), created_by_id, '') AS owner
      FROM yz.customers WHERE deleted_at IS NULL AND NOT disabled`);
    customers = new Map(result.rows.map(r => [r.id, r.owner]));
  }
  for (const row of updated) {
    const { id, display_name, status, roles, permissions, customerIds } = row;
    await db.query(`UPDATE yz.accounts SET display_name = $2, status = $3, roles = $4::text[], permissions = $5::jsonb,
      updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond') WHERE id = $1`,
      [id, display_name, status, roles, JSON.stringify(permissions)]);
    if (!customerIds) continue;
    if (customerIds.some(cid => !customers.has(cid) || customers.get(cid) === id)) reject('可授权客户已变更，请刷新后核对', 409);
    // 保留未在界面展示的授权，以及本人新建、无需显式授权的客户。
    await db.query(`DELETE FROM yz.sales_customer_grants g USING yz.customers c
      WHERE g.sales_account_id = $1 AND g.customer_id = c.id AND c.deleted_at IS NULL AND NOT c.disabled
      AND COALESCE(NULLIF(c.payload->>'createdById', ''), c.created_by_id, '') <> $1
      AND NOT (g.customer_id = ANY($2::text[]))`, [id, customerIds]);
    await db.query(`INSERT INTO yz.sales_customer_grants (sales_account_id, customer_id, granted_by)
      SELECT $1, cid, $3 FROM unnest($2::text[]) AS t(cid) ON CONFLICT DO NOTHING`, [id, customerIds, actorId]);
  }
  return updated.map(({ id, status, roles }) => ({ id, status, roles }));
}
