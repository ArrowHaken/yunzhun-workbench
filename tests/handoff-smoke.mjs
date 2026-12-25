import assert from 'node:assert/strict';
import { once } from 'node:events';
import { demo } from './preview.mjs';

const server = demo({ original: true, monthly: true, liveUI: true }).listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function read(path) {
    const response = await fetch(origin + path, { redirect: 'error' });
    assert.equal(response.status, 200, path);
    return response;
  }
  const json = async path => (await read(path)).json();
  const pages = ['/console/', '/sales/', '/customer/', '/staff/', '/lab/', '/lab/photos.html', '/gridsheet/', '/register/', '/outsource/'];
  for (const path of pages) assert.match(await (await read(path)).text(), /<html\b/i, path);
  const { state } = await json('/lab/api/state');
  const refs = new Set(state.LIBRARIES.map(library => library.no));
  assert.ok(refs.size && !refs.has('') && !refs.has(undefined));
  assert.equal(refs.size, state.LIBRARIES.length);
  const archive = await json('/gridsheet/api/library-archive');
  assert.deepEqual(new Set(archive.rows.map(row => row.ref)), refs);
  for (const area of ['register', 'lab']) {
    assert.deepEqual((await json(`/${area}/api/library-archive`)).rows, archive.rows);
  }
  const qc = await json('/gridsheet/api/library-archive?sheet=qc');
  assert.ok(Array.isArray(qc.rows));
  assert.equal((await json('/gridsheet/api/sync/status')).manual, true);
  assert.ok(Array.isArray((await json('/staff/api/settlement')).clients));
  assert.ok(Array.isArray((await json('/sales/api/orders')).orders));
  console.log(`本机自检通过：${pages.length} 个页面，${refs.size} 个编号，三个入口的档案一致。`);
} finally {
  server.closeAllConnections();
  server.close();
}
