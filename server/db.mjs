import fs from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { editorLayout } from '../yunzhun-gridsheet/server/sheet-layout.mjs';

const { Pool } = pg;
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

export function createDbPool(options = {}) {
  const config = options.connectionString || process.env.DATABASE_URL
    ? { connectionString: options.connectionString || process.env.DATABASE_URL }
    : {
        host: options.host || process.env.PGHOST || '127.0.0.1',
        port: Number(options.port || process.env.PGPORT || 5432),
        database: options.database || process.env.PGDATABASE || 'yunzhun_workbench',
        user: options.user || process.env.PGUSER || 'yunzhun_workbench',
        password: options.password ?? process.env.PGPASSWORD ?? undefined,
      };
  return new Pool({
    ...config,
    max: Number(options.max || process.env.DB_POOL_MAX || 12),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 8_000,
  });
}

/**
 * 生成三本初始空云表（保留原版列宽和表头，零虚构业务数据行）
 */
export function buildInitialEmptyWorkbooks(uiRoot = join(REPO_ROOT, 'reference-ui')) {
  const layoutFile = join(uiRoot, 'yunzhun-gridsheet', 'dist', 'preview-layout.json');
  const layout = JSON.parse(fs.readFileSync(layoutFile, 'utf8'));
  const now = Date.now();
  const ids = ['demo', 'projects', 'payments'];
  return layout.map(({ title, sheets }, i) => {
    const id = ids[i];
    const tabs = sheets.map(({ name, rowCount, widths, headers }, j) => {
      const cells = {};
      headers.forEach((cell, c) => {
        cells[`0:${c}`] = cell;
      });
      return {
        id: j ? 'sheet-seq' : 'sheet-1',
        name,
        rowCount: Math.max(50, rowCount || 50),
        colCount: widths.length,
        colWidths: Object.fromEntries(widths.entries()),
        cells,
      };
    });
    const original = { title, activeSheetId: tabs[0].id, sheets: tabs };
    const payload = id === 'demo' ? editorLayout(original) : original;
    const stamp = now - i * 1000;
    const document = {
      id,
      title,
      revision: 1,
      createdAt: stamp,
      updatedAt: stamp,
      preview: payload.sheets.map((s) => `${s.name} · ${s.colCount} 列`).join(' / '),
    };
    return { id, title, revision: 1, sortOrder: i, document, payload, sync: id === 'demo' ? { base: [] } : null };
  });
}

/**
 * 幂等执行 SQL 迁移并写入初始空库元数据（绝不灌入任何虚构客户/订单/供应商占位行）
 */
export async function initDatabase(pool, {
  uiRoot,
  configDir,
  defaultTrialAutoApprove = process.env.DEFAULT_TRIAL_AUTO_APPROVE === '1',
} = {}) {
  const migrations = ['001_init_schema.sql', '002_supervisor_grade_reviews.sql'];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const file of migrations) {
      await client.query(fs.readFileSync(join(__dirname, 'migrations', file), 'utf8'));
    }

    // 初始化三本空工作簿（仅当尚不存在时写入）
    const existingBooks = await client.query('SELECT count(*)::int AS cnt FROM yz.grid_workbooks');
    if (existingBooks.rows[0].cnt === 0) {
      const books = buildInitialEmptyWorkbooks(uiRoot);
      for (const b of books) {
        await client.query(
          `INSERT INTO yz.grid_workbooks (id, title, revision, sort_order, document_meta, payload, sync_state)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb)
           ON CONFLICT (id) DO NOTHING`,
          [b.id, b.title, b.revision, b.sortOrder, JSON.stringify(b.document), JSON.stringify(b.payload), b.sync ? JSON.stringify(b.sync) : null]
        );
      }
    }

    // 初始化空的 Index 历史台账数据集与独立外送表数据集
    await client.query(
      `INSERT INTO yz.index_registers (dataset, revision, payload, sent_at)
       VALUES ('local-catalogue', 0, '{"status":{},"g":{},"total":{},"extra":[]}'::jsonb, '{}'::jsonb)
       ON CONFLICT (dataset) DO NOTHING`
    );
    await client.query(
      `INSERT INTO yz.outsource_records (dataset, revision, payload)
       VALUES ('default', 0, '{"demo":[]}'::jsonb)
       ON CONFLICT (dataset) DO NOTHING`
    );

    // 初始化系统运行开关（仅首次缺失时按默认值写入，之后由超管在「成员与权限」网页实时切换，重启不覆盖）
    await client.query(
      `INSERT INTO yz.system_settings (key, value)
       VALUES ('trial_auto_approve', $1::jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify(Boolean(defaultTrialAutoApprove))]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // 生成一次性备用超管认领口令文件（若尚未存在 admin 账号且指定了 configDir）
  let bootstrapTokenPath = null;
  if (configDir) {
    fs.mkdirSync(configDir, { mode: 0o700, recursive: true });
    bootstrapTokenPath = join(configDir, 'bootstrap-admin.token');
    const adminCheck = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM yz.accounts WHERE status = 'active' AND 'admin' = ANY(roles)) AS has_admin`
    );
    if (!adminCheck.rows[0].has_admin && !fs.existsSync(bootstrapTokenPath)) {
      const token = randomBytes(9).toString('base64url');
      fs.writeFileSync(bootstrapTokenPath, `${token}\n`, { mode: 0o600 });
    }
  }
  return { bootstrapTokenPath };
}
