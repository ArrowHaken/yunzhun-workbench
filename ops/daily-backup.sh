#!/usr/bin/env bash
# 云准工作台 (yunzhun-workbench) 每日凌晨在线一致性热备 + 异地主机增量同步脚本
#
# 设计要点：
# 1) 数据库：pg_dump -Fc 生成事务一致性快照，并用 pg_restore --list 校验结构完整性，独立保存于 backups/db/（默认保留 14 天）；
# 2) 引用校验：核对数据库 yz.private_files 引用的全部原件均真实存在于磁盘；
# 3) 本机附件硬链接增量快照：使用 rsync --link-dest 对 data/storage 做每日硬链接快照（未变更照片/PDF 零重复占盘）；
# 4) 异地自动同步（通过 /etc/yunzhun-workbench/backup.env 配置远端目标，非阻塞自愈，离线恢复后下次自动补齐）。
set -euo pipefail

APP_ROOT="${YZ_APP_ROOT:-/srv/yunzhun-workbench}"
DATA_DIR="${YZ_DATA_DIR:-${APP_ROOT}/data}"
STORAGE_DIR="${DATA_DIR}/storage"
BACKUP_DIR="${YZ_BACKUP_DIR:-${APP_ROOT}/backups}"
DB_NAME="${PGDATABASE:-yunzhun_workbench}"
RETENTION_DAYS="${YZ_BACKUP_RETENTION_DAYS:-14}"

REMOTE_ENABLED="${YZ_REMOTE_BACKUP_ENABLED:-0}"
REMOTE_HOST="${YZ_REMOTE_BACKUP_HOST:-}"
REMOTE_DIR="${YZ_REMOTE_BACKUP_DIR:-}"
REMOTE_SSH_CONFIG="${YZ_REMOTE_SSH_CONFIG:-}"
REMOTE_KNOWN_HOSTS="${YZ_REMOTE_KNOWN_HOSTS:-}"

STAMP="$(date +%Y%m%d-%H%M%S)"
DB_BACKUP_DIR="${BACKUP_DIR}/db"
SNAP_ROOT="${BACKUP_DIR}/snapshots"
SNAP_DIR="${SNAP_ROOT}/${STAMP}"

DB_DUMP="${DB_BACKUP_DIR}/yunzhun-workbench-${STAMP}.dump"
DB_MANIFEST="${DB_BACKUP_DIR}/yunzhun-workbench-${STAMP}.manifest.txt"
REF_FILES="${DB_BACKUP_DIR}/yunzhun-workbench-${STAMP}.files.txt"

mkdir -p "${DB_BACKUP_DIR}" "${SNAP_ROOT}" "${STORAGE_DIR}"
chmod 700 "${BACKUP_DIR}" "${DB_BACKUP_DIR}" "${SNAP_ROOT}"

echo "[backup] 1/5 pg_dump ${DB_NAME} -> ${DB_DUMP}..."
sudo -u postgres pg_dump -Fc "${DB_NAME}" > "${DB_DUMP}.tmp"
sudo -u postgres pg_restore --list < "${DB_DUMP}.tmp" > "${DB_MANIFEST}"
chmod 600 "${DB_DUMP}.tmp" "${DB_MANIFEST}"
mv "${DB_DUMP}.tmp" "${DB_DUMP}"
sha256sum "${DB_DUMP}" > "${DB_DUMP}.sha256"

echo "[backup] 2/5 verifying referenced private files exist on disk..."
sudo -u postgres psql -d "${DB_NAME}" -Atc "SELECT rel_path FROM yz.private_files;" > "${REF_FILES}"
chmod 600 "${REF_FILES}"
MISSING=0
while IFS= read -r rel; do
  [ -z "${rel}" ] && continue
  if [ ! -f "${STORAGE_DIR}/${rel}" ]; then
    echo "[ERROR] Missing referenced private file: ${STORAGE_DIR}/${rel}" >&2
    MISSING=$((MISSING + 1))
  fi
done < "${REF_FILES}"
if [ "${MISSING}" -gt 0 ]; then
  echo "[FATAL] ${MISSING} referenced files missing! Backup marked failed." >&2
  exit 2
fi

echo "[backup] 3/5 creating hardlink-incremental storage snapshot (${SNAP_DIR})..."
mkdir -p "${SNAP_DIR}/storage"
chmod 700 "${SNAP_DIR}"
if [ -L "${SNAP_ROOT}/latest" ] && [ -d "${SNAP_ROOT}/latest/storage" ]; then
  PREV_STORAGE="$(readlink -f "${SNAP_ROOT}/latest/storage")"
  rsync -a --delete --link-dest="${PREV_STORAGE}" "${STORAGE_DIR}/" "${SNAP_DIR}/storage/"
else
  rsync -a --delete "${STORAGE_DIR}/" "${SNAP_DIR}/storage/"
fi
ln -sfn "${STAMP}" "${SNAP_ROOT}/latest"

echo "[backup] 4/5 pruning local backups older than ${RETENTION_DAYS} days..."
find "${DB_BACKUP_DIR}" -maxdepth 1 -type f -name 'yunzhun-workbench-*' -mtime +"${RETENTION_DAYS}" ! -name "*${STAMP}*" -delete
find "${BACKUP_DIR}" -maxdepth 1 -type f -name 'yunzhun-workbench-*.tar.gz*' -mtime +"${RETENTION_DAYS}" -delete

LATEST_TARGET="$(readlink "${SNAP_ROOT}/latest" || true)"
while IFS= read -r old_snap; do
  [ -z "${old_snap}" ] && continue
  base_name="$(basename "${old_snap}")"
  if [ "${base_name}" != "${LATEST_TARGET}" ] && [ "${base_name}" != "${STAMP}" ]; then
    rm -rf "${old_snap}"
  fi
done < <(find "${SNAP_ROOT}" -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +"${RETENTION_DAYS}")

echo "[backup] 5/5 checking remote backup sync..."
if [ "${REMOTE_ENABLED}" = "1" ] && [ -n "${REMOTE_HOST}" ] && [ -n "${REMOTE_DIR}" ]; then
  SSH_ARGS=(-o BatchMode=yes -o ConnectTimeout=12)
  [ -n "${REMOTE_SSH_CONFIG}" ] && SSH_ARGS+=(-F "${REMOTE_SSH_CONFIG}")
  [ -n "${REMOTE_KNOWN_HOSTS}" ] && SSH_ARGS+=(-o "UserKnownHostsFile=${REMOTE_KNOWN_HOSTS}")
  SSH_CMD="ssh ${SSH_ARGS[*]}"
  set +e
  ssh -n "${SSH_ARGS[@]}" "${REMOTE_HOST}" "mkdir -p '${REMOTE_DIR}/db' '${REMOTE_DIR}/storage' && chmod 700 '${REMOTE_DIR}'" \
    && rsync -az --delete -e "${SSH_CMD}" "${DB_BACKUP_DIR}/" "${REMOTE_HOST}:${REMOTE_DIR}/db/" \
    && rsync -az -e "${SSH_CMD}" "${STORAGE_DIR}/" "${REMOTE_HOST}:${REMOTE_DIR}/storage/" \
    && ssh -n "${SSH_ARGS[@]}" "${REMOTE_HOST}" "printf 'last_sync=%s\nhost=%s\nlatest_db_dump=%s\n' '${STAMP}' '$(hostname)' '$(basename "${DB_DUMP}")' > '${REMOTE_DIR}/LAST_SYNC.txt'"
  RC=$?
  set -e
  if [ "${RC}" -eq 0 ]; then
    echo "[backup] REMOTE SYNC OK -> ${REMOTE_HOST}:${REMOTE_DIR}"
  else
    echo "[WARN] Remote sync failed (exit=${RC}; tunnel may be temporarily offline). Local backup succeeded; next run will auto-catch-up." >&2
  fi
else
  echo "[backup] Remote sync not enabled; skipped."
fi

echo "[backup] SUCCESS -> db=$(du -h "${DB_DUMP}" | cut -f1), total_local_backups=$(du -sh "${BACKUP_DIR}" | cut -f1)"
