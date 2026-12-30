#!/usr/bin/env node
/**
 * CatsCo Artifact 应用状态伴随巡检脚本 (watch-port-health.mjs)
 *
 * 云准工作台生产后端由系统级 systemd 服务 yunzhun-workbench.service（独立低权限用户 yunzhun_wb）
 * 单进程双端口统一承载（127.0.0.1:18910 主工作台 + 127.0.0.1:18911 实验拍照端）。
 * 本脚本供 catsco-agent 执行 artifact-publish 的 install-service.mjs 时作为 -app.service 启动项：
 * 不重复抢占业务端口，而是持续巡检本地端口的 /.well-known/catsco-app.json 与 /health，
 * 使 catsco-artifact-<appId>-app.service 与真实后端健康状态严格联动。
 */
import http from 'node:http';

const port = Number(process.argv[2]);
const expectedAppId = String(process.argv[3] || '').trim();
const intervalMs = Number(process.env.WATCH_INTERVAL_MS || 20_000);

if (!Number.isInteger(port) || port <= 0 || !expectedAppId) {
  console.error('Usage: node watch-port-health.mjs <localPort> <expectedAppId>');
  process.exit(2);
}

function httpGetJson(pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: pathname, timeout: 5000 },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          raw += c;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            return reject(new Error(`HTTP ${res.statusCode} on ${pathname}`));
          }
          try {
            resolve(JSON.parse(raw));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error(`Timeout on ${pathname}`)));
    req.on('error', reject);
  });
}

let failures = 0;

async function checkOnce() {
  try {
    const ident = await httpGetJson('/.well-known/catsco-app.json');
    if (ident?.app_id !== expectedAppId) {
      throw new Error(`Unexpected app_id: got ${ident?.app_id}, expected ${expectedAppId}`);
    }
    const health = await httpGetJson('/health');
    if (!health?.ok) {
      throw new Error(`Health not ok: ${JSON.stringify(health)}`);
    }
    failures = 0;
  } catch (err) {
    failures += 1;
    console.error(`[watch-port-health] ${expectedAppId} (127.0.0.1:${port}) check failed (${failures}/3): ${err.message}`);
    if (failures >= 3) {
      process.exit(1);
    }
  }
}

await checkOnce();
if (failures > 0) {
  process.exit(1);
}
console.log(`[watch-port-health] verified 127.0.0.1:${port} (${expectedAppId}) healthy; monitoring every ${intervalMs}ms`);

const timer = setInterval(checkOnce, intervalMs);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    clearInterval(timer);
    process.exit(0);
  });
}
