-- 云准工作台 (Yunzhun Workbench) PostgreSQL 16 生产数据库初始化 Schema
-- 设计原则：
-- 1. 核心关联键、单号、税号、状态、版本号、金额（统一 BIGINT 整数分 / 千分位）全部采用强类型列 + 唯一约束 + CHECK 约束；
-- 2. 各实体扩展表单字段保存在 payload JSONB NOT NULL 中，保证与已验证领域纯函数 100% 无损双向水合；
-- 3. 写事务通过 yz.domain_revisions / yz.lab_meta 行级锁串行保护乐观锁与编号分配高水位。

CREATE SCHEMA IF NOT EXISTS yz;

-- ============================================================================
-- 0. 基础设施域：全局乐观锁版本锚点 & 私有原件存储表
-- ============================================================================
CREATE TABLE IF NOT EXISTS yz.domain_revisions (
  domain TEXT PRIMARY KEY,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO yz.domain_revisions (domain, revision) VALUES
  ('store', 0),
  ('directory', 0),
  ('finance', 0),
  ('templates', 0),
  ('archive', 0)
ON CONFLICT (domain) DO NOTHING;

CREATE TABLE IF NOT EXISTS yz.private_files (
  id UUID PRIMARY KEY,
  file_key TEXT UNIQUE NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('lab_photo', 'archive_attachment', 'invoice_import', 'invoice_posted', 'template_asset', 'signature_asset')),
  rel_path TEXT UNIQUE NOT NULL,
  original_name TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  sha256 CHAR(64) NOT NULL,
  pages INT,
  owner_type TEXT,
  owner_id TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_private_files_category_owner ON yz.private_files (category, owner_id);
CREATE INDEX IF NOT EXISTS idx_yz_private_files_sha256 ON yz.private_files (sha256);

-- ============================================================================
-- 1. 身份、RBAC 权限、手机拍照设备配对 & 外部客户会话域
-- ============================================================================
CREATE TABLE IF NOT EXISTS yz.accounts (
  id UUID PRIMARY KEY,
  catsco_viewer_id TEXT UNIQUE NOT NULL,
  catsco_uid BIGINT,
  username TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled')),
  roles TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  permissions JSONB NOT NULL DEFAULT '{}'::JSONB,
  phone TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_accounts_catsco_uid ON yz.accounts (catsco_uid);

CREATE TABLE IF NOT EXISTS yz.sales_customer_grants (
  sales_account_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  granted_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (sales_account_id, customer_id)
);

CREATE TABLE IF NOT EXISTS yz.photo_device_pairings (
  id UUID PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES yz.accounts(id) ON DELETE CASCADE,
  pair_code_hash CHAR(64) UNIQUE,
  token_hash CHAR(64) UNIQUE,
  device_name TEXT NOT NULL DEFAULT '实验室拍照手机',
  code_expires_at TIMESTAMPTZ NOT NULL,
  session_expires_at TIMESTAMPTZ,
  paired_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.customer_sessions (
  token_hash CHAR(64) PRIMARY KEY,
  customer_id TEXT NOT NULL,
  created_ip TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_yz_customer_sessions_customer ON yz.customer_sessions (customer_id);

CREATE TABLE IF NOT EXISTS yz.security_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  actor_role TEXT,
  actor_id TEXT,
  target_type TEXT,
  target_id TEXT,
  client_ip TEXT,
  user_agent TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 2. 往来档案域：单位/个人、课题组、客户（含临时待补档）、财务合作方
-- ============================================================================
CREATE TABLE IF NOT EXISTS yz.companies (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  kind TEXT NOT NULL DEFAULT 'company' CHECK (kind IN ('company', 'personal')),
  tax_no VARCHAR(20),
  tax_cleared BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_yz_companies_personal_no_tax CHECK (kind <> 'personal' OR tax_no IS NULL)
);

CREATE TABLE IF NOT EXISTS yz.company_groups (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES yz.companies(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  lead TEXT NOT NULL DEFAULT '',
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);

CREATE TABLE IF NOT EXISTS yz.customers (
  id TEXT PRIMARY KEY,
  code VARCHAR(24) UNIQUE,
  name TEXT NOT NULL,
  company_id TEXT,
  group_id TEXT,
  pending BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_id TEXT,
  disabled BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_customers_company ON yz.customers (company_id);
CREATE INDEX IF NOT EXISTS idx_yz_customers_created_by ON yz.customers (created_by_id);

CREATE TABLE IF NOT EXISTS yz.finance_partners (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  tax_no VARCHAR(20) UNIQUE,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 3. 邀约、送样登记、业务订单、销售签名 & 单据模板域
-- ============================================================================
CREATE TABLE IF NOT EXISTS yz.invites (
  id TEXT PRIMARY KEY,
  sales_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  request_id TEXT,
  status TEXT NOT NULL DEFAULT 'saved',
  intake_no TEXT,
  order_no TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_yz_invites_sales_req
  ON yz.invites (sales_id, request_id)
  WHERE request_id IS NOT NULL AND request_id <> '';

CREATE TABLE IF NOT EXISTS yz.intakes (
  id TEXT PRIMARY KEY,
  intake_no TEXT UNIQUE NOT NULL,
  customer_id TEXT NOT NULL,
  sales_id TEXT,
  invite_id TEXT,
  author_role TEXT,
  author_id TEXT,
  request_id TEXT,
  order_id TEXT UNIQUE,
  confirmed_at TIMESTAMPTZ,
  discarded_at TIMESTAMPTZ,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_yz_intakes_author_req
  ON yz.intakes (author_role, author_id, request_id)
  WHERE author_role IS NOT NULL AND author_id IS NOT NULL AND request_id IS NOT NULL AND request_id <> '';

CREATE TABLE IF NOT EXISTS yz.orders (
  id TEXT PRIMARY KEY,
  order_no TEXT UNIQUE NOT NULL,
  parent_order_id TEXT,
  source_intake_id TEXT UNIQUE,
  customer_id TEXT NOT NULL,
  company_id TEXT,
  sales_id TEXT,
  service_kind TEXT,
  signed BOOLEAN NOT NULL DEFAULT FALSE,
  sign_version TEXT,
  sign_key_hash CHAR(64) UNIQUE,
  signed_at TEXT,
  total_fen BIGINT,
  voided BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_orders_customer ON yz.orders (customer_id);
CREATE INDEX IF NOT EXISTS idx_yz_orders_sales ON yz.orders (sales_id);
CREATE INDEX IF NOT EXISTS idx_yz_orders_parent ON yz.orders (parent_order_id);

CREATE TABLE IF NOT EXISTS yz.seller_signatures (
  seller_id TEXT PRIMARY KEY,
  revision INT NOT NULL DEFAULT 0,
  phone TEXT NOT NULL DEFAULT '',
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.document_templates (
  id TEXT PRIMARY KEY DEFAULT 'default',
  revision INT NOT NULL DEFAULT 0,
  templates_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  seals_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO yz.document_templates (id, revision, templates_payload, seals_payload)
VALUES ('default', 0, '{}'::JSONB, '{}'::JSONB)
ON CONFLICT (id) DO NOTHING;

-- 兼容旧合同与已撤销追加子单审计留存表
CREATE TABLE IF NOT EXISTS yz.legacy_contracts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('contract', 'invoice_contract')),
  customer_id TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.removed_additions (
  seq BIGSERIAL PRIMARY KEY,
  order_id TEXT UNIQUE NOT NULL,
  order_no TEXT UNIQUE NOT NULL,
  parent_order_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  deleted_by TEXT,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  payload JSONB NOT NULL
);

-- ============================================================================
-- 4. 实验工作台、编号高水位与评级审核域
-- ============================================================================
CREATE TABLE IF NOT EXISTS yz.lab_meta (
  id INT PRIMARY KEY CHECK (id = 1),
  rev BIGINT NOT NULL DEFAULT 0 CHECK (rev >= 0),
  execution_high_water BIGINT NOT NULL DEFAULT 0 CHECK (execution_high_water >= 0),
  seq_counters JSONB NOT NULL DEFAULT '{}'::JSONB,
  current_oid TEXT NOT NULL DEFAULT '',
  editor TEXT NOT NULL DEFAULT '',
  extra_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO yz.lab_meta (id, rev, execution_high_water, seq_counters, current_oid, editor)
VALUES (1, 0, 0, '{}'::JSONB, '', '')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS yz.lab_orders (
  id TEXT PRIMARY KEY,
  order_no TEXT UNIQUE NOT NULL,
  source_order_id TEXT UNIQUE,
  customer_id TEXT,
  sales_id TEXT,
  actual_started_at TEXT NOT NULL DEFAULT '',
  archived_at TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  order_meta JSONB NOT NULL DEFAULT '{}'::JSONB,
  ord_form JSONB NOT NULL DEFAULT '{}'::JSONB,
  sample_list JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.lab_samples (
  id TEXT PRIMARY KEY,
  lab_order_id TEXT NOT NULL REFERENCES yz.lab_orders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  source_id TEXT,
  source_sample_id TEXT,
  voided BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  stage_status JSONB NOT NULL DEFAULT '{}'::JSONB,
  stage_data JSONB NOT NULL DEFAULT '{}'::JSONB,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_lab_samples_order ON yz.lab_samples (lab_order_id, sort_order);

CREATE TABLE IF NOT EXISTS yz.lab_load_plans (
  lab_order_id TEXT PRIMARY KEY REFERENCES yz.lab_orders(id) ON DELETE CASCADE,
  notice_revision INT,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.lab_libraries (
  id TEXT PRIMARY KEY,
  sample_id TEXT NOT NULL REFERENCES yz.lab_samples(id) ON DELETE CASCADE,
  library_no TEXT UNIQUE NOT NULL,
  voided BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  stage_status JSONB NOT NULL DEFAULT '{}'::JSONB,
  stage_data JSONB NOT NULL DEFAULT '{}'::JSONB,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_lab_libraries_sample ON yz.lab_libraries (sample_id, sort_order);

CREATE TABLE IF NOT EXISTS yz.lab_grade_reviews (
  id UUID PRIMARY KEY,
  lab_order_id TEXT NOT NULL,
  sample_id TEXT NOT NULL,
  grade CHAR(1) NOT NULL CHECK (grade IN ('A', 'B', 'C', 'D')),
  submitter_id TEXT NOT NULL,
  reviewer_id TEXT NOT NULL,
  reviewer_name TEXT NOT NULL DEFAULT '',
  lab_rev BIGINT NOT NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_yz_no_self_grade_review CHECK (reviewer_id <> submitter_id)
);

CREATE INDEX IF NOT EXISTS idx_yz_lab_grade_reviews_sample ON yz.lab_grade_reviews (sample_id, reviewed_at);

CREATE TABLE IF NOT EXISTS yz.lab_submissions (
  seq BIGSERIAL PRIMARY KEY,
  order_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_lab_submissions_order ON yz.lab_submissions (order_id, seq);

CREATE TABLE IF NOT EXISTS yz.qc_reports (
  lab_order_id TEXT PRIMARY KEY,
  report_code TEXT,
  report_sent_at TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 5. 云表、Index 台账、独立外送表 & 外部库检档案域
-- ============================================================================
CREATE TABLE IF NOT EXISTS yz.grid_workbooks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  sort_order INT NOT NULL DEFAULT 0,
  document_meta JSONB NOT NULL,
  payload JSONB NOT NULL,
  sync_state JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.index_registers (
  dataset TEXT PRIMARY KEY,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  payload JSONB NOT NULL DEFAULT '{"status":{},"g":{},"total":{},"extra":[]}'::JSONB,
  sent_at JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.outsource_records (
  dataset TEXT PRIMARY KEY,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  payload JSONB NOT NULL DEFAULT '{"demo":[]}'::JSONB,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.library_archive_reports (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  order_no TEXT NOT NULL,
  vendor TEXT NOT NULL,
  external_no TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL DEFAULT '',
  report_date TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.library_archive_report_libraries (
  report_id TEXT NOT NULL REFERENCES yz.library_archive_reports(id) ON DELETE CASCADE,
  library_id TEXT NOT NULL,
  library_ref TEXT NOT NULL,
  position INT NOT NULL DEFAULT 0,
  PRIMARY KEY (report_id, library_id)
);

CREATE TABLE IF NOT EXISTS yz.library_dispatches (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  library_id TEXT NOT NULL,
  library_ref TEXT NOT NULL,
  vendor TEXT NOT NULL,
  amount_milli BIGINT NOT NULL CHECK (amount_milli > 0),
  unit CHAR(1) NOT NULL CHECK (unit IN ('G', 'M')),
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_library_dispatches_lib ON yz.library_dispatches (library_id, sort_order);

-- ============================================================================
-- 6. 财务结算、双票代收与提成核算域（金额统一 BIGINT 整数分）
-- ============================================================================
CREATE TABLE IF NOT EXISTS yz.opening_balances (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  at_date TEXT NOT NULL,
  amount_fen BIGINT NOT NULL DEFAULT 0,
  paid_fen BIGINT NOT NULL DEFAULT 0,
  issued_fen BIGINT NOT NULL DEFAULT 0,
  advance_fen BIGINT NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.invoice_imports (
  id TEXT PRIMARY KEY,
  file_id UUID REFERENCES yz.private_files(id) ON DELETE RESTRICT,
  file_sha256 CHAR(64) UNIQUE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'posted')),
  linked_invoice_id TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.invoices (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  inv_no TEXT NOT NULL DEFAULT '',
  issuer_type TEXT NOT NULL DEFAULT 'self' CHECK (issuer_type IN ('self', 'partner')),
  issuer TEXT NOT NULL DEFAULT '',
  partner_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  tax_category VARCHAR(80) NOT NULL DEFAULT '',
  amount_fen BIGINT NOT NULL CHECK (amount_fen > 0),
  at_date TEXT NOT NULL,
  file_id UUID REFERENCES yz.private_files(id) ON DELETE RESTRICT,
  voided BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_invoices_customer ON yz.invoices (customer_id);

CREATE TABLE IF NOT EXISTS yz.payments (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'direct' CHECK (channel IN ('direct', 'agency')),
  agent TEXT,
  partner_id TEXT,
  amount_fen BIGINT NOT NULL CHECK (amount_fen > 0),
  at_date TEXT NOT NULL,
  is_legacy_advance BOOLEAN NOT NULL DEFAULT FALSE,
  voided BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_payments_customer ON yz.payments (customer_id);

CREATE TABLE IF NOT EXISTS yz.collection_invoices (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  inv_no TEXT NOT NULL,
  tax_category VARCHAR(80) NOT NULL DEFAULT '',
  amount_fen BIGINT NOT NULL CHECK (amount_fen > 0),
  at_date TEXT NOT NULL,
  file_id UUID REFERENCES yz.private_files(id) ON DELETE RESTRICT,
  voided BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 硬性约束：每笔原代收款最多一张有效结算票
CREATE UNIQUE INDEX IF NOT EXISTS uq_yz_collection_invoices_active_payment
  ON yz.collection_invoices (payment_id)
  WHERE NOT voided;

CREATE TABLE IF NOT EXISTS yz.collection_transfers (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  amount_fen BIGINT NOT NULL CHECK (amount_fen >= 0),
  fee_fen BIGINT NOT NULL DEFAULT 0 CHECK (fee_fen >= 0),
  at_date TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_yz_collection_transfers_payment ON yz.collection_transfers (payment_id);

CREATE TABLE IF NOT EXISTS yz.advance_deductions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  amount_fen BIGINT NOT NULL CHECK (amount_fen > 0),
  at_date TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.project_overrides (
  order_id TEXT PRIMARY KEY,
  discount_fen BIGINT NOT NULL DEFAULT 0,
  confirmation_total_fen BIGINT,
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.billing_assignments (
  row_key TEXT PRIMARY KEY,
  original_customer_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  group_id TEXT,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.commission_reviews (
  id TEXT PRIMARY KEY,
  order_id TEXT,
  month VARCHAR(7),
  status TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.commission_locks (
  month VARCHAR(7) PRIMARY KEY,
  payload JSONB NOT NULL,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.finance_journal (
  seq BIGSERIAL PRIMARY KEY,
  request_id TEXT UNIQUE NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  result_id TEXT,
  revision BIGINT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS yz.system_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
