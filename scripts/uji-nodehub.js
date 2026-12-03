#!/usr/bin/env node
'use strict';

/**
 * scripts/uji-nodehub.js — bukti Tahap 1a: transport panel ↔ node.
 *
 * Yang dibuktikan (tanpa menyentuh DB dan tanpa mengubah perilaku produksi):
 *   1. MULTI_NODE=0  → BotRunner tetap LocalRunner (jalur lama).
 *   2. Node proses terpisah bisa boot dan bilang SIAP.
 *   3. Token wajib: tanpa token / token salah → 401.
 *   4. Jalur selain POST /rpc → 404 / 405.
 *   5. ping & info menjawab dengan bentuk yang benar.
 *   6. Op bot tanpa baris bot dari panel → 400 (node tidak menebak data sendiri).
 *   7. Body bukan JSON → 400, body > 1 MB → 413.
 *   8. Panel MULTI_NODE=1 → RemoteRunner, dan panel memetakan node mati ke 503.
 *
 * Jalankan dari root proyek:  node scripts/uji-nodehub.js
 */

const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const AKAR = path.join(__dirname, '..');
const TOKEN = 'uji-nodehub-' + 'x'.repeat(24);

let lulus = 0;
let gagal = 0;

function cek(nama, kondisi, ket) {
  if (kondisi) { lulus++; console.log(`  ✓ ${nama}`); }
  else { gagal++; console.log(`  ✗ ${nama}${ket ? ' — ' + ket : ''}`); }
}

function portKosong() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function minta(port, { method = 'POST', jalur = '/rpc', token, body } = {}) {
  return new Promise((resolve) => {
    const data = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
    const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) };
    if (token !== undefined) headers['x-node-token'] = token;
    const req = http.request({ host: '127.0.0.1', port, path: jalur, method, headers }, (res) => {
      const potongan = [];
      res.on('data', (c) => potongan.push(c));
      res.on('end', () => {
        const teks = Buffer.concat(potongan).toString('utf8');
        let isi = null;
        try { isi = JSON.parse(teks); } catch { /* boleh kosong */ }
        resolve({ status: res.statusCode, isi });
      });
    });
    req.on('error', (e) => resolve({ status: 0, galat: e.code || e.message }));
    req.setTimeout(5000, () => { req.destroy(); resolve({ status: 0, galat: 'timeout' }); });
    if (data) req.write(data);
    req.end();
  });
}

function tungguSiap(anak, batasMs = 15000) {
  return new Promise((resolve, reject) => {
    let keluaran = '';
    const timer = setTimeout(() => reject(new Error('node tidak SIAP dalam ' + batasMs + 'ms\n' + keluaran)), batasMs);
    anak.stdout.on('data', (d) => {
      keluaran += d.toString();
      if (keluaran.includes('SIAP')) { clearTimeout(timer); resolve(keluaran); }
    });
    anak.stderr.on('data', (d) => { keluaran += d.toString(); });
    anak.on('exit', (kode) => {
      clearTimeout(timer);
      reject(new Error('node keluar lebih awal, kode ' + kode + '\n' + keluaran));
    });
  });
}

async function utama() {
  console.log('=== 1) MULTI_NODE=0: runner lama ===');
  delete process.env.MULTI_NODE;
  delete process.env.NODE_TOKEN;
  const runner = require(path.join(AKAR, 'engine/botRunner'));
  cek('mode = local', runner.info().mode === 'local', JSON.stringify(runner.info()));
  cek('multiNode = false', runner.info().multiNode === false);

  console.log('\n=== 2) node proses terpisah ===');
  const port = await portKosong();
  const anak = spawn(process.execPath, [path.join(AKAR, 'node/main.js')], {
    cwd: AKAR,
    env: {
      ...process.env,
      MULTI_NODE: '1',
      PERAN: 'node',
      NODE_ID: 'uji-node',
      NODE_TOKEN: TOKEN,
      NODE_PORT: String(port),
      NODE_HOST: '127.0.0.1',
      HUB_URL: 'http://127.0.0.1:3000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const keluaran = await tungguSiap(anak);
    cek('node mencetak SIAP', keluaran.includes('id=uji-node'), keluaran.trim().slice(0, 120));

    console.log('\n=== 3) autentikasi ===');
    const tanpaToken = await minta(port, { body: { v: 1, op: 'ping', args: {} } });
    cek('tanpa token → 401', tanpaToken.status === 401, 'dapat ' + tanpaToken.status);

    const tokenSalah = await minta(port, { token: 'salah-' + 'y'.repeat(20), body: { v: 1, op: 'ping', args: {} } });
    cek('token salah → 401', tokenSalah.status === 401, 'dapat ' + tokenSalah.status);

    const tokenBenar = await minta(port, { token: TOKEN, body: { v: 1, op: 'ping', args: {} } });
    cek('token benar → 200 ok', tokenBenar.status === 200 && tokenBenar.isi?.ok === true, JSON.stringify(tokenBenar.isi));
    cek('ping.pong = true', tokenBenar.isi?.hasil?.pong === true);
    cek('ping.nodeId = uji-node', tokenBenar.isi?.hasil?.nodeId === 'uji-node');

    console.log('\n=== 4) bentuk jalur ===');
    const jalurSalah = await minta(port, { jalur: '/lain', token: TOKEN, body: { v: 1, op: 'ping', args: {} } });
    cek('POST /lain → 404', jalurSalah.status === 404, 'dapat ' + jalurSalah.status);

    const getRpc = await minta(port, { method: 'GET', token: TOKEN });
    cek('GET /rpc → 405', getRpc.status === 405, 'dapat ' + getRpc.status);

    console.log('\n=== 5) info node ===');
    const info = await minta(port, { token: TOKEN, body: { v: 1, op: 'info', args: {} } });
    cek('info ok', info.status === 200 && info.isi?.ok === true);
    cek('info.nodeId = uji-node', info.isi?.hasil?.nodeId === 'uji-node');
    cek('info.peran = node', info.isi?.hasil?.peran === 'node');
    cek('info.siapBot = true (Tahap 1b)', info.isi?.hasil?.siapBot === true);

    console.log('\n=== 6) op bot tanpa data bot ===');
    const opBot = await minta(port, { token: TOKEN, body: { v: 1, op: 'start', args: {} } });
    cek('start tanpa data bot → 400', opBot.status === 400, 'dapat ' + opBot.status);
    cek('pesan menyebut baris tabel bot', String(opBot.isi?.pesan || '').includes('baris tabel bot'), opBot.isi?.pesan);

    const opAsing = await minta(port, { token: TOKEN, body: { v: 1, op: 'drop-table', args: {} } });
    cek('op asing → 400', opAsing.status === 400, 'dapat ' + opAsing.status);

    console.log('\n=== 7) body tidak sah ===');
    const bukanJson = await minta(port, { token: TOKEN, body: 'bukan json' });
    cek('bukan JSON → 400', bukanJson.status === 400, 'dapat ' + bukanJson.status);

    const versiSalah = await minta(port, { token: TOKEN, body: { v: 99, op: 'ping', args: {} } });
    cek('versi protokol salah → 400', versiSalah.status === 400, 'dapat ' + versiSalah.status);

    const besar = await minta(port, { token: TOKEN, body: { v: 1, op: 'ping', args: { isi: 'x'.repeat(1100 * 1024) } } });
    cek('body > 1 MB → 413', besar.status === 413, 'dapat ' + besar.status);
  } finally {
    anak.kill('SIGTERM');
  }

  console.log('\n=== 8) panel MULTI_NODE=1 → RemoteRunner ===');
  process.env.MULTI_NODE = '1';
  process.env.PERAN = 'panel';
  process.env.NODE_TOKEN = TOKEN;
  process.env.NODE_URL = 'http://127.0.0.1:' + port;
  delete require.cache[require.resolve(path.join(AKAR, 'config/multiNode'))];
  delete require.cache[require.resolve(path.join(AKAR, 'engine/botRunner'))];
  const runnerPanel = require(path.join(AKAR, 'engine/botRunner'));
  cek('mode = remote', runnerPanel.info().mode === 'remote', JSON.stringify(runnerPanel.info()));

  const mati = await runnerPanel.start({ id: 999999 })
    .then(() => ({ ok: true }))
    .catch((e) => ({ ok: false, status: e.status, pesan: e.message }));
  cek('node mati → 503 (bukan 500/502)', mati.ok === false && mati.status === 503, JSON.stringify(mati));

  const aksiGrup = await runnerPanel.listGroups(999999)
    .then(() => ({ ok: true }))
    .catch((e) => ({ ok: false, status: e.status }));
  cek('aksi grup → 501 jujur', aksiGrup.ok === false && aksiGrup.status === 501, JSON.stringify(aksiGrup));

  console.log('\n=== 9) env kurang ditolak ===');
  delete process.env.NODE_TOKEN;
  delete require.cache[require.resolve(path.join(AKAR, 'config/multiNode'))];
  delete require.cache[require.resolve(path.join(AKAR, 'engine/botRunner'))];
  delete require.cache[require.resolve(path.join(AKAR, 'engine/nodeHub/remoteRunner'))];
  const runnerKurang = require(path.join(AKAR, 'engine/botRunner'));
  const kurang = await runnerKurang.start({ id: 1 }).then(() => ({ ok: true })).catch((e) => ({ ok: false, pesan: e.message }));
  cek('NODE_TOKEN kosong → error jelas', kurang.ok === false && /NODE_TOKEN/.test(kurang.pesan), JSON.stringify(kurang));

  console.log(`\nHASIL: ${lulus} lulus, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
}

utama().catch((e) => {
  console.error('UJI GAGAL:', e.message);
  process.exit(1);
});
