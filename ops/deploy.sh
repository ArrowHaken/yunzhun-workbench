#!/usr/bin/env bash
# 云准工作台生产环境一键发布脚本（在 PR 合并入 main 分支后于目标服务器执行）
set -euo pipefail

APP_DIR="${YZ_APP_DIR:-/srv/yunzhun-workbench/app}"
NODE_BIN_DIR="${YZ_NODE_BIN_DIR:-/srv/yunzhun-workbench/runtime/node/bin}"
export PATH="${NODE_BIN_DIR}:${PATH}"

cd "${APP_DIR}"
run_git() {
  if [ "$(id -un)" = "yunzhun_wb" ]; then
    git "$@"
  else
    sudo -u yunzhun_wb git "$@"
  fi
}

OLD_HEAD="$(run_git rev-parse HEAD)"

echo "[deploy] 1/4 fetching origin/main..."
run_git fetch --prune origin main
run_git merge --ff-only origin/main
NEW_HEAD="$(run_git rev-parse HEAD)"

if [ "${OLD_HEAD}" = "${NEW_HEAD}" ]; then
  echo "[deploy] already at latest commit (${NEW_HEAD}); restarting health check only."
else
  echo "[deploy] updated ${OLD_HEAD:0:7} -> ${NEW_HEAD:0:7}"
  if run_git diff --name-only "${OLD_HEAD}" "${NEW_HEAD}" | grep -qE '^package(-lock)?\.json$'; then
    echo "[deploy] 2/4 package-lock changed -> running npm ci --ignore-scripts..."
    sudo -u yunzhun_wb env PATH="${PATH}" npm ci --ignore-scripts --registry=https://registry.npmmirror.com
  fi
fi

chmod +x "${APP_DIR}/ops/"*.sh "${APP_DIR}/ops/"*.mjs
cp "${APP_DIR}/ops/yunzhun-workbench.service" /etc/systemd/system/yunzhun-workbench.service
cp "${APP_DIR}/ops/yunzhun-workbench-backup.service" /etc/systemd/system/yunzhun-workbench-backup.service
cp "${APP_DIR}/ops/yunzhun-workbench-backup.timer" /etc/systemd/system/yunzhun-workbench-backup.timer

echo "[deploy] 3/4 reloading systemd & restarting yunzhun-workbench.service..."
systemctl daemon-reload
systemctl restart yunzhun-workbench.service
sleep 1
systemctl is-active --quiet yunzhun-workbench.service

echo "[deploy] 4/4 verifying all 3 local ports (18910 / 18911 / 18912)..."
for P in 18910 18911 18912; do
  curl -sf "http://127.0.0.1:${P}/health" >/dev/null
  printf "  port %s OK: %s\n" "${P}" "$(curl -sf "http://127.0.0.1:${P}/.well-known/catsco-app.json")"
done

echo "[deploy] SUCCESS at commit ${NEW_HEAD:0:7}"
