import { createHash, randomUUID } from 'node:crypto';
import { fen } from '../yunzhun-staff-desk/settlement.mjs';
import { projectKey } from '../demo/project-confirmation.mjs';

function toFenOrZero(val) {
  if (val === undefined || val === null || val === '') return 0;
  try {
    return fen(val);
  } catch {
    const n = Math.round(Number(val) * 100);
    return Number.isSafeInteger(n) ? n : 0;
  }
}

function toMilli(val) {
  const n = Math.round(Number(val) * 1000);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

function stripData({ data, ...rest }) {
  return rest;
}

/**
 * PostgreSQL 关系型事务仓储层：
 * - 将规范化关系表无损水合为原装领域纯函数所需的 store / lab / books / archive / register / outsource 聚合；
 * - 将领域函数修改后的状态在同一个 PostgreSQL ACID 事务内拆解落回各强类型表与唯一约束索引；
 * - 所有大二进制文件（实验照片、发票 PDF/图、库检报告原件）先经 fileStore fsync 写盘，库内仅存元数据引用。
 */
export function createRepository(pool, fileStore) {
  // --------------------------------------------------------------------------
  // 1. 水合 Store（档案、邀约、登记、订单、签署、模板、财务、提成）
  // --------------------------------------------------------------------------
  async function hydrateStore(client, { includeInvoiceId = null, includeAllPendingImportBytes = false } = {}) {
    const [
      revsRes,
      companiesRes,
      groupsRes,
      customersRes,
      partnersRes,
      invitesRes,
      intakesRes,
      ordersRes,
      removedAddRes,
      sellerSigRes,
      tplRes,
      legacyCtrRes,
      openingRes,
      importsRes,
      invoicesRes,
      paymentsRes,
      collInvRes,
      transfersRes,
      deductionsRes,
      overridesRes,
      assignRes,
      commRevRes,
      commLockRes,
      journalRes,
    ] = await Promise.all([
      client.query('SELECT domain, revision FROM yz.domain_revisions'),
      client.query('SELECT payload FROM yz.companies ORDER BY sort_order ASC, created_at ASC'),
      client.query('SELECT payload FROM yz.company_groups ORDER BY sort_order ASC, created_at ASC'),
      client.query('SELECT payload FROM yz.customers ORDER BY sort_order ASC, created_at ASC'),
      client.query('SELECT payload FROM yz.finance_partners ORDER BY sort_order ASC, updated_at ASC'),
      client.query('SELECT payload FROM yz.invites ORDER BY sort_order ASC, created_at ASC'),
      client.query('SELECT payload FROM yz.intakes ORDER BY sort_order ASC, created_at ASC'),
      client.query('SELECT payload FROM yz.orders ORDER BY sort_order ASC, created_at ASC'),
      client.query('SELECT payload FROM yz.removed_additions ORDER BY seq ASC'),
      client.query('SELECT payload FROM yz.seller_signatures ORDER BY seller_id ASC'),
      client.query("SELECT revision, templates_payload, seals_payload FROM yz.document_templates WHERE id = 'default'"),
      client.query('SELECT kind, payload FROM yz.legacy_contracts ORDER BY sort_order ASC'),
      client.query('SELECT payload FROM yz.opening_balances ORDER BY sort_order ASC'),
      client.query(
        `SELECT ii.id, ii.status, ii.file_id, ii.payload, pf.rel_path, pf.mime_type, pf.original_name, pf.pages
         FROM yz.invoice_imports ii
         LEFT JOIN yz.private_files pf ON pf.id = ii.file_id
         ORDER BY ii.sort_order ASC, ii.created_at DESC`
      ),
      client.query(
        `SELECT inv.id, inv.file_id, inv.payload, pf.rel_path, pf.mime_type, pf.original_name, pf.pages
         FROM yz.invoices inv
         LEFT JOIN yz.private_files pf ON pf.id = inv.file_id
         ORDER BY inv.sort_order ASC, inv.created_at ASC`
      ),
      client.query('SELECT is_legacy_advance, payload FROM yz.payments ORDER BY sort_order ASC, created_at ASC'),
      client.query(
        `SELECT ci.id, ci.file_id, ci.payload, pf.rel_path, pf.mime_type, pf.original_name, pf.pages
         FROM yz.collection_invoices ci
         LEFT JOIN yz.private_files pf ON pf.id = ci.file_id
         ORDER BY ci.sort_order ASC, ci.created_at ASC`
      ),
      client.query('SELECT payload FROM yz.collection_transfers ORDER BY sort_order ASC, created_at ASC'),
      client.query('SELECT payload FROM yz.advance_deductions ORDER BY sort_order ASC, created_at ASC'),
      client.query('SELECT order_id, confirmation_total_fen, payload FROM yz.project_overrides'),
      client.query('SELECT row_key, payload FROM yz.billing_assignments'),
      client.query('SELECT payload FROM yz.commission_reviews ORDER BY sort_order ASC'),
      client.query('SELECT month, payload FROM yz.commission_locks'),
      client.query('SELECT payload FROM yz.finance_journal ORDER BY seq ASC'),
    ]);

    const revMap = new Map(revsRes.rows.map((r) => [r.domain, Number(r.revision)]));
    const tplRow = tplRes.rows[0] || { revision: 0, templates_payload: {}, seals_payload: {} };

    const invoiceImages = {};
    const invoiceImports = importsRes.rows.map((r) => {
      const item = { ...r.payload };
      if (
        r.rel_path &&
        ((includeAllPendingImportBytes && r.status === 'pending') || includeInvoiceId === r.id) &&
        fileStore.existsSync(r.rel_path)
      ) {
        item.data = fileStore.readBytesSync(r.rel_path).toString('base64');
      }
      return item;
    });

    for (const r of [...invoicesRes.rows, ...collInvRes.rows]) {
      if (r.file_id && r.rel_path && (includeInvoiceId === r.id || includeInvoiceId === '*')) {
        if (fileStore.existsSync(r.rel_path)) {
          invoiceImages[r.id] = {
            name: r.original_name || r.payload?.invoiceFileName || '',
            type: r.mime_type || r.payload?.invoiceFileType || 'image/png',
            ...(r.pages ? { pages: r.pages } : {}),
            data: fileStore.readBytesSync(r.rel_path).toString('base64'),
          };
        }
      }
    }

    const projects = {};
    const confirmationTotals = {};
    for (const r of overridesRes.rows) {
      if (r.payload && Object.keys(r.payload).length > 0) {
        projects[r.order_id] = r.payload;
      }
      if (r.confirmation_total_fen !== null && r.confirmation_total_fen !== undefined) {
        confirmationTotals[r.order_id] = Number(r.confirmation_total_fen) / 100;
      }
    }

    const billingAssignments = {};
    for (const r of assignRes.rows) {
      billingAssignments[r.row_key] = r.payload;
    }

    const commissionLocks = {};
    for (const r of commLockRes.rows) {
      commissionLocks[r.month] = r.payload;
    }

    const payments = [];
    const advances = [];
    for (const r of paymentsRes.rows) {
      if (r.is_legacy_advance) advances.push(r.payload);
      else payments.push(r.payload);
    }

    const contracts = [];
    const invoiceContracts = [];
    for (const r of legacyCtrRes.rows) {
      if (r.kind === 'invoice_contract') invoiceContracts.push(r.payload);
      else contracts.push(r.payload);
    }

    return {
      directoryRevision: revMap.get('directory') || 0,
      financeRevision: revMap.get('finance') || 0,
      companies: companiesRes.rows.map((r) => r.payload),
      groups: groupsRes.rows.map((r) => r.payload),
      customers: customersRes.rows.map((r) => r.payload),
      financePartners: partnersRes.rows.map((r) => r.payload),
      invites: invitesRes.rows.map((r) => r.payload),
      intakes: intakesRes.rows.map((r) => r.payload),
      orders: ordersRes.rows.map((r) => r.payload),
      removedAdditions: removedAddRes.rows.map((r) => r.payload),
      sellerSignatures: sellerSigRes.rows.map((r) => r.payload),
      documentTemplates: tplRow.templates_payload || {},
      seals: tplRow.seals_payload || {},
      contracts,
      invoiceContracts,
      invoices: [],
      openingBalances: openingRes.rows.map((r) => r.payload),
      invoiceImports,
      invoiceImages,
      invoiceDocs: invoicesRes.rows.map((r) => r.payload),
      payments,
      advances,
      collectionInvoices: collInvRes.rows.map((r) => r.payload),
      collectionTransfers: transfersRes.rows.map((r) => r.payload),
      advanceDeductions: deductionsRes.rows.map((r) => r.payload),
      projects,
      confirmationTotals,
      billingAssignments,
      commissionReviews: commRevRes.rows.map((r) => r.payload),
      commissionLocks,
      financeJournal: journalRes.rows.map((r) => r.payload),
    };
  }

  // --------------------------------------------------------------------------
  // 2. 持久化 Store（先写新文件并 fsync，再更新关系表与唯一约束）
  // --------------------------------------------------------------------------
  async function persistStore(client, store) {
    // 维护 domain_revisions
    await client.query(
      `UPDATE yz.domain_revisions SET revision = $2, updated_at = now() WHERE domain = $1`,
      ['directory', Number(store.directoryRevision || 0)]
    );
    await client.query(
      `UPDATE yz.domain_revisions SET revision = $2, updated_at = now() WHERE domain = $1`,
      ['finance', Number(store.financeRevision || 0)]
    );

    // A) 往来档案域（注意外键顺序：先清理已删客户/组别/单位，再 upsert 单位 -> 组别 -> 客户）
    const companies = store.companies || [];
    const groups = store.groups || [];
    const customers = store.customers || [];
    const partners = store.financePartners || [];

    const customerIds = customers.map((c) => c.id);
    const groupIds = groups.map((g) => g.id);
    const companyIds = companies.map((c) => c.id);
    const partnerIds = partners.map((p) => p.id);

    await client.query('DELETE FROM yz.customers WHERE NOT (id = ANY($1::text[]))', [customerIds]);
    await client.query('DELETE FROM yz.company_groups WHERE NOT (id = ANY($1::text[]))', [groupIds]);
    await client.query('DELETE FROM yz.companies WHERE NOT (id = ANY($1::text[]))', [companyIds]);
    await client.query('DELETE FROM yz.finance_partners WHERE NOT (id = ANY($1::text[]))', [partnerIds]);

    for (const [idx, co] of companies.entries()) {
      const kind = co.kind === 'personal' || co.type === '个人' ? 'personal' : 'company';
      const taxNo = kind === 'personal' ? null : (co.tax ? String(co.tax).trim() || null : null);
      await client.query(
        `INSERT INTO yz.companies (id, name, kind, tax_no, tax_cleared, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           kind = EXCLUDED.kind,
           tax_no = EXCLUDED.tax_no,
           tax_cleared = EXCLUDED.tax_cleared,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [co.id, co.name, kind, taxNo, Boolean(co.taxCleared), idx, JSON.stringify(co)]
      );
    }

    for (const [idx, g] of groups.entries()) {
      await client.query(
        `INSERT INTO yz.company_groups (id, company_id, name, lead, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           company_id = EXCLUDED.company_id,
           name = EXCLUDED.name,
           lead = EXCLUDED.lead,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [g.id, g.companyId, g.name, String(g.lead || ''), idx, JSON.stringify(g)]
      );
    }

    for (const [idx, c] of customers.entries()) {
      await client.query(
        `INSERT INTO yz.customers (id, code, name, company_id, group_id, pending, created_by_id, disabled, deleted_at, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           code = EXCLUDED.code,
           name = EXCLUDED.name,
           company_id = EXCLUDED.company_id,
           group_id = EXCLUDED.group_id,
           pending = EXCLUDED.pending,
           created_by_id = EXCLUDED.created_by_id,
           disabled = EXCLUDED.disabled,
           deleted_at = EXCLUDED.deleted_at,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          c.id,
          c.code || null,
          c.name,
          c.companyId || null,
          c.groupId || null,
          Boolean(c.pending),
          c.createdById || null,
          Boolean(c.disabled),
          c.deletedAt || null,
          idx,
          JSON.stringify(c),
        ]
      );
    }

    for (const [idx, p] of partners.entries()) {
      await client.query(
        `INSERT INTO yz.finance_partners (id, name, tax_no, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           tax_no = EXCLUDED.tax_no,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [p.id, p.name, p.taxNo ? String(p.taxNo).trim() : null, idx, JSON.stringify(p)]
      );
    }

    // B) 邀约、登记、订单、已撤销子单、签名与模板域
    const invites = store.invites || [];
    await client.query('DELETE FROM yz.invites WHERE NOT (id = ANY($1::text[]))', [invites.map((i) => i.id)]);
    for (const [idx, inv] of invites.entries()) {
      await client.query(
        `INSERT INTO yz.invites (id, sales_id, customer_id, request_id, status, intake_no, order_no, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           intake_no = EXCLUDED.intake_no,
           order_no = EXCLUDED.order_no,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          inv.id,
          String(inv.salesId || ''),
          String(inv.customerId || ''),
          inv.requestId || null,
          String(inv.status || 'saved'),
          inv.intakeNo || null,
          inv.orderNo || null,
          idx,
          JSON.stringify(inv),
        ]
      );
    }

    const intakes = store.intakes || [];
    await client.query('DELETE FROM yz.intakes WHERE NOT (id = ANY($1::text[]))', [intakes.map((i) => i.id)]);
    const intakeByOrderId = new Map();
    for (const [idx, item] of intakes.entries()) {
      if (item.orderId) intakeByOrderId.set(item.orderId, item.id);
      await client.query(
        `INSERT INTO yz.intakes (id, intake_no, customer_id, sales_id, invite_id, author_role, author_id, request_id, order_id, confirmed_at, discarded_at, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           order_id = EXCLUDED.order_id,
           confirmed_at = EXCLUDED.confirmed_at,
           discarded_at = EXCLUDED.discarded_at,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          item.id,
          item.no,
          item.customerId,
          item.salesId || null,
          item.inviteId || null,
          item.authorRole || null,
          item.authorId || null,
          item.requestId || null,
          item.orderId || null,
          item.confirmedAt || null,
          item.discardedAt || null,
          idx,
          JSON.stringify(item),
        ]
      );
    }

    const orders = store.orders || [];
    await client.query('DELETE FROM yz.orders WHERE NOT (id = ANY($1::text[]))', [orders.map((o) => o.id)]);
    for (const [idx, o] of orders.entries()) {
      const sourceIntakeId = !o.parentOrderId ? (intakeByOrderId.get(o.id) || o.data?.intakeId || null) : null;
      const signKey = projectKey(o.sign) || null;
      const signVersion = o.sign?.version ? String(o.sign.version) : null;
      const totalVal = o.sign?.snapshot?.total ?? null;
      const totalFen = totalVal != null ? toFenOrZero(totalVal) : null;
      await client.query(
        `INSERT INTO yz.orders (
           id, order_no, parent_order_id, source_intake_id, customer_id, company_id, sales_id,
           service_kind, signed, sign_version, sign_key_hash, signed_at, total_fen, voided, deleted_at, sort_order, payload, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,now())
         ON CONFLICT (id) DO UPDATE SET
           order_no = EXCLUDED.order_no,
           parent_order_id = EXCLUDED.parent_order_id,
           source_intake_id = EXCLUDED.source_intake_id,
           customer_id = EXCLUDED.customer_id,
           company_id = EXCLUDED.company_id,
           sales_id = EXCLUDED.sales_id,
           service_kind = EXCLUDED.service_kind,
           signed = EXCLUDED.signed,
           sign_version = EXCLUDED.sign_version,
           sign_key_hash = EXCLUDED.sign_key_hash,
           signed_at = EXCLUDED.signed_at,
           total_fen = EXCLUDED.total_fen,
           voided = EXCLUDED.voided,
           deleted_at = EXCLUDED.deleted_at,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          o.id,
          o.no,
          o.parentOrderId || null,
          sourceIntakeId,
          o.customerId,
          o.companyId || null,
          o.salesId || null,
          o.serviceKind || null,
          Boolean(o.signed || o.sign?.signedAt),
          signVersion,
          signKey,
          o.sign?.signedAt || o.signedAt || null,
          totalFen,
          Boolean(o.voided || o.cancelled),
          o.deletedAt || null,
          idx,
          JSON.stringify(o),
        ]
      );
    }

    for (const r of store.removedAdditions || []) {
      if (!r?.order?.id || !r?.record?.requestId) continue;
      await client.query(
        `INSERT INTO yz.removed_additions (order_id, order_no, parent_order_id, request_id, deleted_by, deleted_at, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (order_id) DO NOTHING`,
        [
          r.order.id,
          r.order.no,
          r.order.parentOrderId,
          r.record.requestId,
          r.deletedBy || null,
          r.deletedAt || new Date().toISOString(),
          JSON.stringify(r),
        ]
      );
    }

    const sellerSigs = store.sellerSignatures || [];
    await client.query('DELETE FROM yz.seller_signatures WHERE NOT (seller_id = ANY($1::text[]))', [
      sellerSigs.map((s) => s.sellerId),
    ]);
    for (const s of sellerSigs) {
      await client.query(
        `INSERT INTO yz.seller_signatures (seller_id, revision, phone, payload, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, now())
         ON CONFLICT (seller_id) DO UPDATE SET
           revision = EXCLUDED.revision,
           phone = EXCLUDED.phone,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [s.sellerId, Number(s.revision || 0), String(s.phone || ''), JSON.stringify(s)]
      );
    }

    await client.query(
      `INSERT INTO yz.document_templates (id, revision, templates_payload, seals_payload, updated_at)
       VALUES ('default', $1, $2::jsonb, $3::jsonb, now())
       ON CONFLICT (id) DO UPDATE SET
         revision = EXCLUDED.revision,
         templates_payload = EXCLUDED.templates_payload,
         seals_payload = EXCLUDED.seals_payload,
         updated_at = now()`,
      [
        Number(store.documentTemplates?.revision || 0),
        JSON.stringify(store.documentTemplates || {}),
        JSON.stringify(store.seals || {}),
      ]
    );

    // 兼容旧合同
    const allLegacyContracts = [
      ...(store.contracts || []).map((c, i) => ({ kind: 'contract', row: c, idx: i })),
      ...(store.invoiceContracts || []).map((c, i) => ({ kind: 'invoice_contract', row: c, idx: i })),
    ];
    await client.query('DELETE FROM yz.legacy_contracts WHERE NOT (id = ANY($1::text[]))', [
      allLegacyContracts.map((x) => x.row.id),
    ]);
    for (const { kind, row, idx } of allLegacyContracts) {
      await client.query(
        `INSERT INTO yz.legacy_contracts (id, kind, customer_id, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, sort_order = EXCLUDED.sort_order, updated_at = now()`,
        [row.id, kind, row.customerId || null, idx, JSON.stringify(row)]
      );
    }

    // C) 财务结算、发票原件（先 fsync 落盘）、回款、双票与提成域
    // 1. 查出已存在的发票文件关联，避免未水合 data 的历史发票丢失 file_id
    const existingImportFilesRes = await client.query('SELECT id, file_id, file_sha256 FROM yz.invoice_imports');
    const existingImportFiles = new Map(existingImportFilesRes.rows.map((r) => [r.id, r]));

    const existingInvFilesRes = await client.query(
      'SELECT id, file_id FROM yz.invoices WHERE file_id IS NOT NULL UNION ALL SELECT id, file_id FROM yz.collection_invoices WHERE file_id IS NOT NULL'
    );
    const existingPostedFiles = new Map(existingInvFilesRes.rows.map((r) => [r.id, r.file_id]));

    async function ensurePrivateFile(category, fileKey, { bytes, name, type, pages, ownerType, ownerId }) {
      const written = fileStore.writeBytesSync(category, fileKey, bytes);
      await client.query(
        `INSERT INTO yz.private_files (id, file_key, category, rel_path, original_name, mime_type, size_bytes, sha256, pages, owner_type, owner_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          written.id,
          `${category}:${fileKey}:${written.id}`,
          category,
          written.relPath,
          String(name || ''),
          String(type || 'application/octet-stream'),
          written.sizeBytes,
          written.sha256,
          pages ?? null,
          ownerType || null,
          ownerId || null,
        ]
      );
      return written;
    }

    // 处理 invoiceImports
    const imports = store.invoiceImports || [];
    await client.query('DELETE FROM yz.invoice_imports WHERE NOT (id = ANY($1::text[]))', [imports.map((i) => i.id)]);
    for (const [idx, imp] of imports.entries()) {
      let fileId = existingImportFiles.get(imp.id)?.file_id || null;
      let sha256 = imp.digest || existingImportFiles.get(imp.id)?.file_sha256 || '';
      if (!fileId && imp.data) {
        const bytes = Buffer.from(imp.data, 'base64');
        const written = await ensurePrivateFile('invoice_import', imp.id, {
          bytes,
          name: imp.name,
          type: imp.type,
          pages: imp.pages,
          ownerType: 'invoice_import',
          ownerId: imp.id,
        });
        fileId = written.id;
        sha256 = sha256 || written.sha256;
      }
      if (!sha256) sha256 = createHash('sha256').update(imp.id).digest('hex');
      if (imp.status === 'posted' && imp.linkedId && fileId && !existingPostedFiles.has(imp.linkedId)) {
        existingPostedFiles.set(imp.linkedId, fileId);
      }
      await client.query(
        `INSERT INTO yz.invoice_imports (id, file_id, file_sha256, status, linked_invoice_id, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           file_id = COALESCE(EXCLUDED.file_id, yz.invoice_imports.file_id),
           status = EXCLUDED.status,
           linked_invoice_id = EXCLUDED.linked_invoice_id,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [imp.id, fileId, sha256, imp.status || 'pending', imp.linkedId || null, idx, JSON.stringify(stripData(imp))]
      );
    }

    // 处理直接拍照入账产生的 store.invoiceImages
    for (const [invId, img] of Object.entries(store.invoiceImages || {})) {
      if (!existingPostedFiles.has(invId) && img?.data) {
        const bytes = Buffer.from(img.data, 'base64');
        const written = await ensurePrivateFile('invoice_posted', invId, {
          bytes,
          name: img.name || `${invId}.png`,
          type: img.type || 'image/png',
          pages: img.pages,
          ownerType: 'invoice',
          ownerId: invId,
        });
        existingPostedFiles.set(invId, written.id);
      }
    }

    // 期初余额
    const openings = store.openingBalances || [];
    await client.query('DELETE FROM yz.opening_balances WHERE NOT (id = ANY($1::text[]))', [openings.map((o) => o.id)]);
    for (const [idx, ob] of openings.entries()) {
      await client.query(
        `INSERT INTO yz.opening_balances (id, customer_id, at_date, amount_fen, paid_fen, issued_fen, advance_fen, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, sort_order = EXCLUDED.sort_order, updated_at = now()`,
        [
          ob.id,
          ob.customerId,
          ob.at,
          toFenOrZero(ob.amount),
          toFenOrZero(ob.paid),
          toFenOrZero(ob.issued),
          toFenOrZero(ob.advance),
          idx,
          JSON.stringify(ob),
        ]
      );
    }

    // 项目票
    const invoiceDocs = store.invoiceDocs || [];
    await client.query('DELETE FROM yz.invoices WHERE NOT (id = ANY($1::text[]))', [invoiceDocs.map((i) => i.id)]);
    for (const [idx, doc] of invoiceDocs.entries()) {
      const fileId = existingPostedFiles.get(doc.id) || null;
      await client.query(
        `INSERT INTO yz.invoices (id, customer_id, inv_no, issuer_type, issuer, partner_id, title, tax_category, amount_fen, at_date, file_id, voided, sort_order, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           voided = EXCLUDED.voided,
           file_id = COALESCE(EXCLUDED.file_id, yz.invoices.file_id),
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload`,
        [
          doc.id,
          doc.customerId,
          String(doc.invNo || ''),
          doc.issuerType === 'partner' ? 'partner' : 'self',
          String(doc.issuer || '云准'),
          doc.partnerId || null,
          String(doc.title || ''),
          String(doc.taxCategory || ''),
          Math.max(1, toFenOrZero(doc.amount)),
          String(doc.at || ''),
          fileId,
          Boolean(doc.voided),
          idx,
          JSON.stringify(doc),
        ]
      );
    }

    // 回款与历史预付款
    const allPayments = [
      ...(store.payments || []).map((p, idx) => ({ row: p, isLegacy: false, idx })),
      ...(store.advances || []).map((p, idx) => ({ row: p, isLegacy: true, idx })),
    ];
    await client.query('DELETE FROM yz.payments WHERE NOT (id = ANY($1::text[]))', [allPayments.map((x) => x.row.id)]);
    for (const { row, isLegacy, idx } of allPayments) {
      await client.query(
        `INSERT INTO yz.payments (id, customer_id, channel, agent, partner_id, amount_fen, at_date, is_legacy_advance, voided, sort_order, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           voided = EXCLUDED.voided,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload`,
        [
          row.id,
          row.customerId,
          row.channel === 'agency' || row.agent ? 'agency' : 'direct',
          row.agent || null,
          row.partnerId || null,
          Math.max(1, toFenOrZero(row.amount)),
          String(row.at || ''),
          isLegacy,
          Boolean(row.voided),
          idx,
          JSON.stringify(row),
        ]
      );
    }

    // 代收结算票（受 uq_yz_collection_invoices_active_payment 保护）
    const collInvs = store.collectionInvoices || [];
    await client.query('DELETE FROM yz.collection_invoices WHERE NOT (id = ANY($1::text[]))', [collInvs.map((i) => i.id)]);
    for (const [idx, ci] of collInvs.entries()) {
      const fileId = existingPostedFiles.get(ci.id) || null;
      await client.query(
        `INSERT INTO yz.collection_invoices (id, payment_id, customer_id, inv_no, tax_category, amount_fen, at_date, file_id, voided, sort_order, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           voided = EXCLUDED.voided,
           file_id = COALESCE(EXCLUDED.file_id, yz.collection_invoices.file_id),
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload`,
        [
          ci.id,
          ci.paymentId,
          ci.customerId,
          String(ci.invNo || ''),
          String(ci.taxCategory || ''),
          Math.max(1, toFenOrZero(ci.amount)),
          String(ci.at || ''),
          fileId,
          Boolean(ci.voided),
          idx,
          JSON.stringify(ci),
        ]
      );
    }

    // 代收转回与损耗
    const transfers = store.collectionTransfers || [];
    await client.query('DELETE FROM yz.collection_transfers WHERE NOT (id = ANY($1::text[]))', [transfers.map((t) => t.id)]);
    for (const [idx, tr] of transfers.entries()) {
      await client.query(
        `INSERT INTO yz.collection_transfers (id, payment_id, customer_id, amount_fen, fee_fen, at_date, sort_order, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, sort_order = EXCLUDED.sort_order`,
        [
          tr.id,
          tr.paymentId,
          tr.customerId,
          Math.max(0, toFenOrZero(tr.amount)),
          Math.max(0, toFenOrZero(tr.fee)),
          String(tr.at || ''),
          idx,
          JSON.stringify(tr),
        ]
      );
    }

    // 预付/余额抵扣
    const deductions = store.advanceDeductions || [];
    await client.query('DELETE FROM yz.advance_deductions WHERE NOT (id = ANY($1::text[]))', [deductions.map((d) => d.id)]);
    for (const [idx, d] of deductions.entries()) {
      await client.query(
        `INSERT INTO yz.advance_deductions (id, customer_id, payment_id, project_id, amount_fen, at_date, sort_order, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, sort_order = EXCLUDED.sort_order`,
        [d.id, d.customerId, d.paymentId, d.projectId, Math.max(1, toFenOrZero(d.amount)), String(d.at || ''), idx, JSON.stringify(d)]
      );
    }

    // 项目减款与固定总额
    const overrideOrderIds = [...new Set([...Object.keys(store.projects || {}), ...Object.keys(store.confirmationTotals || {})])];
    await client.query('DELETE FROM yz.project_overrides WHERE NOT (order_id = ANY($1::text[]))', [overrideOrderIds]);
    for (const oid of overrideOrderIds) {
      const proj = store.projects?.[oid] || {};
      const confTotal = store.confirmationTotals?.[oid];
      await client.query(
        `INSERT INTO yz.project_overrides (order_id, discount_fen, confirmation_total_fen, payload, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, now())
         ON CONFLICT (order_id) DO UPDATE SET
           discount_fen = EXCLUDED.discount_fen,
           confirmation_total_fen = EXCLUDED.confirmation_total_fen,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [oid, toFenOrZero(proj.discount), confTotal != null ? toFenOrZero(confTotal) : null, JSON.stringify(proj)]
      );
    }

    // 报销归属改挂
    const assignEntries = Object.entries(store.billingAssignments || {});
    await client.query('DELETE FROM yz.billing_assignments WHERE NOT (row_key = ANY($1::text[]))', [
      assignEntries.map(([k]) => k),
    ]);
    for (const [rowKey, val] of assignEntries) {
      await client.query(
        `INSERT INTO yz.billing_assignments (row_key, original_customer_id, customer_id, group_id, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, now())
         ON CONFLICT (row_key) DO UPDATE SET
           customer_id = EXCLUDED.customer_id,
           group_id = EXCLUDED.group_id,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [rowKey, val.originalCustomerId, val.customerId, val.groupId || null, JSON.stringify(val)]
      );
    }

    // 提成审核与月度锁账
    const commReviews = store.commissionReviews || [];
    await client.query('DELETE FROM yz.commission_reviews WHERE NOT (id = ANY($1::text[]))', [commReviews.map((r) => r.id)]);
    for (const [idx, r] of commReviews.entries()) {
      await client.query(
        `INSERT INTO yz.commission_reviews (id, order_id, month, status, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [r.id, r.orderId || null, r.month || null, r.status || null, idx, JSON.stringify(r)]
      );
    }

    const commLocks = Object.entries(store.commissionLocks || {});
    await client.query('DELETE FROM yz.commission_locks WHERE NOT (month = ANY($1::text[]))', [commLocks.map(([m]) => m)]);
    for (const [month, val] of commLocks) {
      await client.query(
        `INSERT INTO yz.commission_locks (month, payload, locked_at)
         VALUES ($1, $2::jsonb, now())
         ON CONFLICT (month) DO UPDATE SET payload = EXCLUDED.payload`,
        [month, JSON.stringify(val)]
      );
    }

    // 财务命令账本（全局 UNIQUE (request_id) 幂等键，只追加不篡改）
    for (const j of store.financeJournal || []) {
      await client.query(
        `INSERT INTO yz.finance_journal (request_id, actor_id, action, result_id, revision, payload)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (request_id) DO NOTHING`,
        [
          j.requestId,
          j.userId || j.by || 'system',
          j.command?.action || 'unknown',
          j.id || null,
          Number(store.financeRevision || 0),
          JSON.stringify(j),
        ]
      );
    }
  }

  // --------------------------------------------------------------------------
  // 3. 水合 & 持久化 Lab（实验工作台、样本拆份、文库唯一编号、质检报告、历史提交）
  // --------------------------------------------------------------------------
  async function hydrateLabBundle(client) {
    const [metaRes, ordersRes, samplesRes, plansRes, libsRes, subRes, reportsRes] = await Promise.all([
      client.query('SELECT * FROM yz.lab_meta WHERE id = 1'),
      client.query('SELECT * FROM yz.lab_orders ORDER BY sort_order ASC, updated_at ASC'),
      client.query('SELECT * FROM yz.lab_samples ORDER BY sort_order ASC, updated_at ASC'),
      client.query('SELECT * FROM yz.lab_load_plans ORDER BY sort_order ASC'),
      client.query('SELECT * FROM yz.lab_libraries ORDER BY sort_order ASC, updated_at ASC'),
      client.query('SELECT payload FROM yz.lab_submissions ORDER BY seq ASC'),
      client.query('SELECT payload FROM yz.qc_reports ORDER BY sort_order ASC'),
    ]);

    const meta = metaRes.rows[0] || { rev: 0, execution_high_water: 0, seq_counters: {}, current_oid: '', editor: '' };
    const ORDERS = [];
    const ORD = {};
    const sampleLists = {};

    for (const r of ordersRes.rows) {
      ORDERS.push({ ...r.order_meta, id: r.id, no: r.order_no });
      ORD[r.id] = r.ord_form || {};
      if (r.sample_list != null) {
        sampleLists[r.id] = r.sample_list;
      }
    }

    const SAMPLES = [];
    const D = {};
    for (const s of samplesRes.rows) {
      SAMPLES.push({ ...s.payload, id: s.id, oid: s.lab_order_id, name: s.name, st: s.stage_status || {} });
      D[s.id] = s.stage_data || {};
    }

    const LIBRARIES = [];
    const LD = {};
    for (const l of libsRes.rows) {
      LIBRARIES.push({ ...l.payload, id: l.id, sid: l.sample_id, no: l.library_no, st: l.stage_status || {} });
      if (l.stage_data && Object.keys(l.stage_data).length > 0) {
        LD[l.id] = l.stage_data;
      }
    }

    const LOADPLAN = plansRes.rows.map((p) => p.payload);
    const OID = meta.current_oid && ORDERS.some((o) => o.id === meta.current_oid) ? meta.current_oid : (ORDERS[0]?.id || '');

    const lab = {
      previewScenarios: 1,
      rev: Number(meta.rev || 0),
      executionHighWater: Number(meta.execution_high_water || 0),
      seq: meta.seq_counters || {},
      OID,
      editor: meta.editor || '',
      updatedAt: meta.updated_at ? new Date(meta.updated_at).toISOString() : new Date().toISOString(),
      ORDERS,
      ORD,
      SAMPLES,
      D,
      LIBRARIES,
      LD,
      LOADPLAN,
      ...(Object.keys(sampleLists).length > 0 ? { sampleLists } : {}),
    };

    return {
      lab,
      submissions: subRes.rows.map((r) => r.payload),
      reports: reportsRes.rows.map((r) => r.payload),
    };
  }

  async function persistLabBundle(client, { lab, submissions, reports, gradeAudit = null }) {
    await client.query(
      `UPDATE yz.lab_meta SET
         rev = $1,
         execution_high_water = $2,
         seq_counters = $3::jsonb,
         current_oid = $4,
         editor = $5,
         updated_at = $6
       WHERE id = 1`,
      [
        Number(lab.rev || 0),
        Number(lab.executionHighWater || 0),
        JSON.stringify(lab.seq || {}),
        String(lab.OID || ''),
        String(lab.editor || ''),
        lab.updatedAt || new Date().toISOString(),
      ]
    );

    const orders = lab.ORDERS || [];
    const samples = lab.SAMPLES || [];
    const libs = lab.LIBRARIES || [];
    const plans = lab.LOADPLAN || [];

    // 先删多余子项再 upsert 父项
    await client.query('DELETE FROM yz.lab_libraries WHERE NOT (id = ANY($1::text[]))', [libs.map((l) => l.id)]);
    await client.query('DELETE FROM yz.lab_load_plans WHERE NOT (lab_order_id = ANY($1::text[]))', [
      plans.map((p) => p.orderId),
    ]);
    await client.query('DELETE FROM yz.lab_samples WHERE NOT (id = ANY($1::text[]))', [samples.map((s) => s.id)]);
    await client.query('DELETE FROM yz.lab_orders WHERE NOT (id = ANY($1::text[]))', [orders.map((o) => o.id)]);

    for (const [idx, o] of orders.entries()) {
      const ordForm = lab.ORD?.[o.id] || {};
      const sampleList = lab.sampleLists?.[o.id] ?? null;
      await client.query(
        `INSERT INTO yz.lab_orders (
           id, order_no, source_order_id, customer_id, sales_id, actual_started_at, archived_at,
           sort_order, order_meta, ord_form, sample_list, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,now())
         ON CONFLICT (id) DO UPDATE SET
           order_no = EXCLUDED.order_no,
           source_order_id = EXCLUDED.source_order_id,
           customer_id = EXCLUDED.customer_id,
           sales_id = EXCLUDED.sales_id,
           actual_started_at = EXCLUDED.actual_started_at,
           archived_at = EXCLUDED.archived_at,
           sort_order = EXCLUDED.sort_order,
           order_meta = EXCLUDED.order_meta,
           ord_form = EXCLUDED.ord_form,
           sample_list = EXCLUDED.sample_list,
           updated_at = now()`,
        [
          o.id,
          o.no,
          o.sourceOrderId || null,
          o.customerId || null,
          o.salesId || null,
          String(o.actualStartedAt || ''),
          o.arch?.at || o.archivedAt || null,
          idx,
          JSON.stringify(o),
          JSON.stringify(ordForm),
          sampleList ? JSON.stringify(sampleList) : null,
        ]
      );
    }

    for (const [idx, s] of samples.entries()) {
      const { st = {}, ...topPayload } = s;
      const stageData = lab.D?.[s.id] || {};
      await client.query(
        `INSERT INTO yz.lab_samples (
           id, lab_order_id, name, source_id, source_sample_id, voided, sort_order,
           stage_status, stage_data, payload, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,now())
         ON CONFLICT (id) DO UPDATE SET
           lab_order_id = EXCLUDED.lab_order_id,
           name = EXCLUDED.name,
           source_id = EXCLUDED.source_id,
           source_sample_id = EXCLUDED.source_sample_id,
           voided = EXCLUDED.voided,
           sort_order = EXCLUDED.sort_order,
           stage_status = EXCLUDED.stage_status,
           stage_data = EXCLUDED.stage_data,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          s.id,
          s.oid,
          s.name,
          s.sourceId || null,
          s.sourceSampleId || null,
          Boolean(s.voided || stageData?.voided),
          idx,
          JSON.stringify(st),
          JSON.stringify(stageData),
          JSON.stringify(topPayload),
        ]
      );
    }

    for (const [idx, p] of plans.entries()) {
      if (!p?.orderId) continue;
      await client.query(
        `INSERT INTO yz.lab_load_plans (lab_order_id, notice_revision, sort_order, payload, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, now())
         ON CONFLICT (lab_order_id) DO UPDATE SET
           notice_revision = EXCLUDED.notice_revision,
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [p.orderId, p.notice?.revision ?? null, idx, JSON.stringify(p)]
      );
    }

    for (const [idx, l] of libs.entries()) {
      const { st = {}, ...topPayload } = l;
      const stageData = lab.LD?.[l.id] || {};
      await client.query(
        `INSERT INTO yz.lab_libraries (
           id, sample_id, library_no, voided, sort_order, stage_status, stage_data, payload, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,now())
         ON CONFLICT (id) DO UPDATE SET
           sample_id = EXCLUDED.sample_id,
           library_no = EXCLUDED.library_no,
           voided = EXCLUDED.voided,
           sort_order = EXCLUDED.sort_order,
           stage_status = EXCLUDED.stage_status,
           stage_data = EXCLUDED.stage_data,
           payload = EXCLUDED.payload,
           updated_at = now()`,
        [
          l.id,
          l.sid,
          l.no,
          Boolean(l.voided),
          idx,
          JSON.stringify(st),
          JSON.stringify(stageData),
          JSON.stringify(topPayload),
        ]
      );
    }

    // 评级审核独立审计表（触发数据库级 CHECK (reviewer_id <> submitter_id) 硬防线）
    if (gradeAudit) {
      await client.query(
        `INSERT INTO yz.lab_grade_reviews (
           id, lab_order_id, sample_id, grade, submitter_id, reviewer_id, reviewer_name, lab_rev
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          randomUUID(),
          gradeAudit.orderId,
          gradeAudit.sampleId,
          gradeAudit.grade,
          gradeAudit.submitterId,
          gradeAudit.reviewerId,
          gradeAudit.reviewerName || '',
          Number(lab.rev || 0),
        ]
      );
    }

    // 增量追加 lab_submissions
    if (Array.isArray(submissions)) {
      const countRes = await client.query('SELECT count(*)::int AS cnt FROM yz.lab_submissions');
      const existingCount = countRes.rows[0].cnt;
      for (let i = existingCount; i < submissions.length; i++) {
        const sub = submissions[i];
        await client.query(`INSERT INTO yz.lab_submissions (order_id, payload) VALUES ($1, $2::jsonb)`, [
          sub.orderId || '',
          JSON.stringify(sub),
        ]);
      }
    }

    // 对客质检报告快照
    if (Array.isArray(reports)) {
      await client.query('DELETE FROM yz.qc_reports WHERE NOT (lab_order_id = ANY($1::text[]))', [
        reports.map((r) => r.id),
      ]);
      for (const [idx, r] of reports.entries()) {
        await client.query(
          `INSERT INTO yz.qc_reports (lab_order_id, report_code, report_sent_at, sort_order, payload, updated_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, now())
           ON CONFLICT (lab_order_id) DO UPDATE SET
             report_code = EXCLUDED.report_code,
             report_sent_at = EXCLUDED.report_sent_at,
             sort_order = EXCLUDED.sort_order,
             payload = EXCLUDED.payload,
             updated_at = now()`,
          [r.id, r.code || null, r.reportSentAt || null, idx, JSON.stringify(r)]
        );
      }
    }
  }

  // --------------------------------------------------------------------------
  // 4. 云表 (grid_workbooks)、Index 台账、独立外送表、外部库检档案
  // --------------------------------------------------------------------------
  async function hydrateBooks(client) {
    const res = await client.query('SELECT * FROM yz.grid_workbooks ORDER BY sort_order ASC, updated_at DESC');
    const map = new Map();
    for (const r of res.rows) {
      map.set(r.id, {
        document: { ...r.document_meta, revision: Number(r.revision) },
        payload: r.payload,
        ...(r.sync_state ? { sync: r.sync_state } : {}),
      });
    }
    return map;
  }

  async function persistBooks(client, booksMap) {
    const ids = [...booksMap.keys()];
    await client.query('DELETE FROM yz.grid_workbooks WHERE NOT (id = ANY($1::text[]))', [ids]);
    let idx = 0;
    for (const [id, entry] of booksMap.entries()) {
      await client.query(
        `INSERT INTO yz.grid_workbooks (id, title, revision, sort_order, document_meta, payload, sync_state, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, now())
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           revision = EXCLUDED.revision,
           sort_order = EXCLUDED.sort_order,
           document_meta = EXCLUDED.document_meta,
           payload = EXCLUDED.payload,
           sync_state = EXCLUDED.sync_state,
           updated_at = now()`,
        [
          id,
          entry.document.title,
          Number(entry.document.revision || 1),
          idx++,
          JSON.stringify(entry.document),
          JSON.stringify(entry.payload),
          entry.sync ? JSON.stringify(entry.sync) : null,
        ]
      );
    }
  }

  async function hydrateRegister(client, dataset = 'local-catalogue') {
    const res = await client.query('SELECT * FROM yz.index_registers WHERE dataset = $1', [dataset]);
    if (!res.rows.length) {
      return { revision: 0, data: { status: {}, g: {}, total: {}, extra: [] }, sentAt: {} };
    }
    const r = res.rows[0];
    return {
      revision: Number(r.revision),
      data: r.payload,
      sentAt: r.sent_at || {},
      by: r.updated_by || undefined,
      at: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
    };
  }

  async function persistRegister(client, dataset, next) {
    await client.query(
      `INSERT INTO yz.index_registers (dataset, revision, payload, sent_at, updated_by, updated_at)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)
       ON CONFLICT (dataset) DO UPDATE SET
         revision = EXCLUDED.revision,
         payload = EXCLUDED.payload,
         sent_at = EXCLUDED.sent_at,
         updated_by = EXCLUDED.updated_by,
         updated_at = EXCLUDED.updated_at`,
      [
        dataset,
        Number(next.revision),
        JSON.stringify(next.data),
        JSON.stringify(next.sentAt || {}),
        next.by || null,
        next.at || new Date().toISOString(),
      ]
    );
  }

  async function hydrateOutsource(client, dataset = 'default') {
    const res = await client.query('SELECT * FROM yz.outsource_records WHERE dataset = $1', [dataset]);
    if (!res.rows.length) return { revision: 0, data: { demo: [] } };
    const r = res.rows[0];
    return {
      revision: Number(r.revision),
      data: r.payload,
      by: r.updated_by || undefined,
      at: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
    };
  }

  async function persistOutsource(client, dataset, next) {
    await client.query(
      `INSERT INTO yz.outsource_records (dataset, revision, payload, updated_by, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, $5)
       ON CONFLICT (dataset) DO UPDATE SET
         revision = EXCLUDED.revision,
         payload = EXCLUDED.payload,
         updated_by = EXCLUDED.updated_by,
         updated_at = EXCLUDED.updated_at`,
      [dataset, Number(next.revision), JSON.stringify(next.data), next.by || null, next.at || new Date().toISOString()]
    );
  }

  async function syncArchiveFromDiskState(client, state) {
    await client.query(
      `UPDATE yz.domain_revisions SET revision = $1, updated_at = now() WHERE domain = 'archive'`,
      [Number(state.revision || 0)]
    );
    const reports = state.reports || [];
    const dispatches = state.dispatches || [];

    await client.query('DELETE FROM yz.library_archive_reports WHERE NOT (id = ANY($1::text[]))', [
      reports.map((r) => r.id),
    ]);
    for (const [idx, r] of reports.entries()) {
      await client.query(
        `INSERT INTO yz.library_archive_reports (
           id, order_id, order_no, vendor, external_no, received_at, report_date, source, sort_order, payload, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
         ON CONFLICT (id) DO UPDATE SET
           sort_order = EXCLUDED.sort_order,
           payload = EXCLUDED.payload`,
        [
          r.id,
          String(r.orderId || ''),
          String(r.orderNo || ''),
          String(r.vendor || ''),
          String(r.externalNo || ''),
          String(r.receivedAt || ''),
          String(r.reportDate || ''),
          String(r.source || 'manual'),
          idx,
          JSON.stringify(r),
          r.by || null,
        ]
      );
      await client.query('DELETE FROM yz.library_archive_report_libraries WHERE report_id = $1', [r.id]);
      for (const [pos, libId] of (r.libraryIds || []).entries()) {
        await client.query(
          `INSERT INTO yz.library_archive_report_libraries (report_id, library_id, library_ref, position)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (report_id, library_id) DO NOTHING`,
          [r.id, libId, r.refs?.[pos] || '', pos]
        );
      }
    }

    await client.query('DELETE FROM yz.library_dispatches WHERE NOT (id = ANY($1::text[]))', [
      dispatches.map((d) => d.id),
    ]);
    for (const [idx, d] of dispatches.entries()) {
      await client.query(
        `INSERT INTO yz.library_dispatches (
           id, order_id, library_id, library_ref, vendor, amount_milli, unit, sort_order, payload, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
         ON CONFLICT (id) DO NOTHING`,
        [
          d.id,
          d.orderId,
          d.libraryId,
          d.ref,
          d.vendor,
          toMilli(d.amount),
          d.unit === 'M' ? 'M' : 'G',
          idx,
          JSON.stringify(d),
          d.by || null,
        ]
      );
    }
  }

  // --------------------------------------------------------------------------
  // 5. 实验照片持久化（与 yz.private_files 双向映射）
  // --------------------------------------------------------------------------
  async function loadAllLabPhotos() {
    const res = await pool.query(
      `SELECT file_key, rel_path FROM yz.private_files WHERE category = 'lab_photo' ORDER BY created_at ASC`
    );
    const initialPhotos = {};
    for (const r of res.rows) {
      if (fileStore.existsSync(r.rel_path)) {
        initialPhotos[r.file_key] = fileStore.readBytesSync(r.rel_path).toString('base64');
      }
    }
    return initialPhotos;
  }

  async function saveLabPhotoFile(fileKey, bytes, createdBy = null) {
    const ext = fileKey.split('.').pop()?.toLowerCase();
    const mime = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[ext] || 'image/jpeg';
    const written = fileStore.writeBytesSync('lab_photo', fileKey, bytes);
    await pool.query(
      `INSERT INTO yz.private_files (id, file_key, category, rel_path, original_name, mime_type, size_bytes, sha256, owner_type, created_by)
       VALUES ($1, $2, 'lab_photo', $3, $4, $5, $6, $7, 'lab_sample', $8)
       ON CONFLICT (file_key) DO UPDATE SET
         rel_path = EXCLUDED.rel_path,
         size_bytes = EXCLUDED.size_bytes,
         sha256 = EXCLUDED.sha256`,
      [written.id, fileKey, written.relPath, fileKey, mime, written.sizeBytes, written.sha256, createdBy]
    );
  }

  // --------------------------------------------------------------------------
  // 6. 通用 PostgreSQL 行锁串行事务封装
  // --------------------------------------------------------------------------
  async function withTransaction({ lockStore = false, lockLab = false } = {}, fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (lockStore) {
        await client.query('SELECT domain FROM yz.domain_revisions ORDER BY domain FOR UPDATE');
      }
      if (lockLab) {
        await client.query('SELECT id FROM yz.lab_meta WHERE id = 1 FOR UPDATE');
      }
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    pool,
    fileStore,
    hydrateStore,
    persistStore,
    hydrateLabBundle,
    persistLabBundle,
    hydrateBooks,
    persistBooks,
    hydrateRegister,
    persistRegister,
    hydrateOutsource,
    persistOutsource,
    syncArchiveFromDiskState,
    loadAllLabPhotos,
    saveLabPhotoFile,
    withTransaction,
  };
}
