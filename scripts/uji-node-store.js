'use strict';

/**
 * scripts/uji-node-store.js — bukti Tahap 1b.
 *
 * Yang dibuktikan:
 *   1. Di proses node, `db.*` jalan lewat RPC ke panel (RemoteStore) — bukan
 *      SQL lokal. Buktinya koneksi DB node sengaja diarahkan ke port mati.
 *   2. Panel menolak token salah, op store yang tidak ada, dan event tanpa botId.
 *   3. Event (log/QR) yang dikirim node benar-benar sampai ke relay panel.
 *   4. Op bot di node (start tanpa data bot, status, stop-if-running) menjawab
 *      wajar tanpa menyentuh engine yang tidak hidup.
 *
 * Tidak menyentuh bot pelanggan: hanya membaca bot yang sudah ada, dan satu
 * tulis "nilai sama" (setStatus dengan status yang sedang dipakai).
 */

const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const AKAR = path.join(__dirname, '..');
const TOKEN = 'uji-node-store-token-2026-abcdef';

// Panel mini di proses ini. Env diset sebelum modul yang membacanya dimuat.
process.env.MULTI_NODE = '1';
process.env.PERAN = 'panel';
process.env.NODE_TOKEN = TOKEN;

const cfg = require(path.join(AKAR, 'config/multiNode'));
const { bacaJson, balas, panggil } = require(path.join(AKAR, 'engine/nodeHub/protokol'));
const panel = require(path.join(AKAR, 'engine/nodeHub/panel'));
const lokal = require(path.join(AKAR, 'engine/store/local'));

let lulus = 0;
let gagal = 0;
function cek(nama, syarat, ket) {
  if (syarat) { lulus++; console.log('  ✓ ' + nama); return; }
  gagal++;
  console.log('  ✗ ' + nama + (ket ? ' — ' + ket : ''));
}

function portKosong() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function post(url, body, token) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': data.length,
        'x-node-token': token || '',
      },
    }, (res) => {
      const pot = [];
      res.on('data', (c) => pot.push(c));
      res.on('end', () => {
        let isi = null;
        try { isi = JSON.parse(Buffer.concat(pot).toString('utf8')); } catch { /* biarkan null */ }
        resolve({ status: res.statusCode, isi });
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

const ANAK = `
const akar = process.argv[1];
const store = require(akar + '/engine/store');
const { db } = store;
(async () => {
  const out = {};
  out.tipe = store.tipe();
  out.ping = await db.sistem.ping();
  const bots = await db.bot.list();
  out.ids = bots.map(b => Number(b.id)).sort((a, b) => a - b);
  const b4 = await db.bot.get(4);
  out.bot4 = b4 ? { id: Number(b4.id), platform: b4.platform, status: b4.status } : null;
  if (b4) {
    out.tulis = await db.bot.setStatus(4, b4.status);
    const lagi = await db.bot.get(4);
    out.statusSama = String(lagi && lagi.status) === String(b4.status);
  }
  try { await db.bot.opTidakAda(); out.opAsing = 'lolos'; }
  catch (e) { out.opAsing = (e.status || 'x') + '|' + e.message; }
  try { await db.tidakAdaDomain.list(); out.domainAsing = 'lolos'; }
  catch (e) { out.domainAsing = (e.status || 'x') + '|' + e.message; }
  console.log('HASIL=' + JSON.stringify(out));
  const { buatServer } = require(akar + '/engine/nodeHub/node');
  const srv = buatServer();
  srv.listen(Number(process.env.NODE_PORT), '127.0.0.1', () => console.log('SIAP'));
})().catch(e => { console.error('GAGAL=' + (e.status || '') + ' ' + e.message); process.exit(1); });
`;

(async () => {
  console.log('== uji RemoteStore (Tahap 1b) ==');

  // --- panel mini ---
  const tertangkap = [];
  panel.pasangRelay((ev) => tertangkap.push(ev));

  const panelServer = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/internal/node-rpc') {
      return balas(res, 404, { ok: false, pesan: 'bukan jalur panel' });
    }
    let isi;
    try { isi = await bacaJson(req); } catch (e) { return balas(res, e.status || 400, { ok: false, pesan: e.message }); }
    const out = await panel.tangani(isi, req.headers['x-node-token']);
    return balas(res, out.status, out.body);
  });
  await new Promise((r) => panelServer.listen(0, '127.0.0.1', r));
  const portPanel = panelServer.address().port;
  const alamatPanel = 'http://127.0.0.1:' + portPanel;

  // --- pembanding dari DB asli (proses panel) ---
  const botsLokal = await lokal.bot.list();
  const idsLokal = botsLokal.map((b) => Number(b.id)).sort((a, b) => a - b);
  const bot4Lokal = await lokal.bot.get(4);

  // --- anak proses: peran node ---
  const portNode = await portKosong();
  const anak = spawn(process.execPath, ['-e', ANAK, AKAR], {
    cwd: AKAR,
    env: {
      ...process.env,
      MULTI_NODE: '1',
      PERAN: 'node',
      NODE_ID: 'uji-node-1',
      NODE_TOKEN: TOKEN,
      HUB_URL: alamatPanel,
      NODE_PORT: String(portNode),
      // Sengaja: kalau RemoteStore diam-diam jatuh ke LocalStore, ini langsung gagal.
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_NAME: 'tidak_ada',
    },
  });

  // Anak dibiarkan hidup: server RPC-nya dipakai di bagian [4].
  process.on('exit', () => { try { anak.kill('SIGKILL'); } catch { /* sudah mati */ } });
  const keluaran = await tungguSemua(anak, 'SIAP');

  function tungguSemua(c, pola) {
    return new Promise((resolve, reject) => {
      let buf = '';
      const waktu = setTimeout(() => reject(new Error('timeout menunggu ' + pola + '\n' + buf.slice(-500))), 30000);
      c.stdout.on('data', (d) => {
        buf += d.toString();
        if (buf.includes(pola)) { clearTimeout(waktu); resolve(buf); }
      });
      c.stderr.on('data', (d) => { buf += d.toString(); });
      c.on('exit', (kode) => {
        clearTimeout(waktu);
        if (buf.includes(pola)) return resolve(buf);
        reject(new Error('anak keluar kode ' + kode + '\n' + buf.slice(-800)));
      });
    });
  }

  // ambil JSON HASIL dari keluaran
  const m = /HASIL=(\{.*\})/.exec(keluaran || '');
  let hasil = null;
  try { hasil = m ? JSON.parse(m[1]) : null; } catch { hasil = null; }

  console.log('\n[1] store di node lewat panel');
  cek('anak jalan sebagai node (HASIL terbaca)', !!hasil, keluaran ? keluaran.slice(-300) : 'tanpa keluaran');
  if (hasil) {
    cek("tipe store = remote", hasil.tipe === 'remote', 'dapat: ' + hasil.tipe);
    cek('db.sistem.ping() lewat RPC jalan', hasil.ping !== undefined && hasil.ping !== null);
    cek('db.bot.list() = daftar DB panel', JSON.stringify(hasil.ids) === JSON.stringify(idsLokal),
      'node=' + JSON.stringify(hasil.ids) + ' panel=' + JSON.stringify(idsLokal));
    cek('db.bot.get(4) lengkap', !!hasil.bot4 && hasil.bot4.platform === bot4Lokal.platform,
      JSON.stringify(hasil.bot4));
    cek('tulis (setStatus nilai sama) diterima', !!hasil.tulis || hasil.tulis === 0 || hasil.tulis === undefined,
      'dapat: ' + JSON.stringify(hasil.tulis));
    cek('status bot tidak berubah', hasil.statusSama === true);
    cek('op store asing ditolak 404', String(hasil.opAsing).startsWith('404'), String(hasil.opAsing));
    cek('domain store asing ditolak 404', String(hasil.domainAsing).startsWith('404'), String(hasil.domainAsing));
  }

  console.log('\n[2] penjaga jalur panel');
  const tokenSalah = await post(alamatPanel + '/internal/node-rpc', { v: 1, op: 'ping' }, 'salah');
  cek('token salah → 401', tokenSalah.status === 401, 'dapat ' + tokenSalah.status);
  const versiSalah = await post(alamatPanel + '/internal/node-rpc', { v: 99, op: 'ping' }, TOKEN);
  cek('versi protokol salah → 400', versiSalah.status === 400, 'dapat ' + versiSalah.status);
  const opNgarang = await post(alamatPanel + '/internal/node-rpc', { v: 1, op: 'dumpdb' }, TOKEN);
  cek('op panel asing → 400', opNgarang.status === 400, 'dapat ' + opNgarang.status);
  const eventTanpaBot = await post(alamatPanel + '/internal/node-rpc', { v: 1, op: 'event', args: { ev: { type: 'log' } } }, TOKEN);
  cek('event tanpa botId → 400', eventTanpaBot.status === 400, 'dapat ' + eventTanpaBot.status);

  console.log('\n[3] relay event node → panel');
  const kirimEvent = await post(alamatPanel + '/internal/node-rpc', {
    v: 1, op: 'event', args: { ev: { botId: 4, type: 'log', payload: 'uji 1b', ts: Date.now() } },
  }, TOKEN);
  cek('event diterima panel → 200', kirimEvent.status === 200, 'dapat ' + kirimEvent.status);
  cek('event sampai ke relay', tertangkap.length === 1 && tertangkap[0].payload === 'uji 1b',
    'tertangkap: ' + JSON.stringify(tertangkap));

  console.log('\n[4] op bot di node');
  const alamatNode = 'http://127.0.0.1:' + portNode;
  const info = await panggil(alamatNode, 'info', {}, { token: TOKEN, timeoutMs: 5000 });
  cek('info.siapBot = true', info && info.siapBot === true, JSON.stringify(info && info.siapBot));
  cek('info.store = remote', info && info.store === 'remote', String(info && info.store));

  let stStart = null;
  try { await panggil(alamatNode, 'start', {}, { token: TOKEN, timeoutMs: 5000 }); }
  catch (e) { stStart = e.status; }
  cek('start tanpa data bot → 400', stStart === 400, 'dapat ' + stStart);

  const st = await panggil(alamatNode, 'status', { botId: 4 }, { token: TOKEN, timeoutMs: 5000 });
  cek('status bot 4 = tidak jalan di node', st && st.running === false, JSON.stringify(st));

  const sir = await panggil(alamatNode, 'stop-if-running', { botId: 4, bot: bot4Lokal }, { token: TOKEN, timeoutMs: 8000 });
  cek('stop-if-running bot mati → skipped', sir && sir.skipped === true, JSON.stringify(sir));

  let token400 = null;
  try { await panggil(alamatNode, 'info', {}, { token: 'salah', timeoutMs: 5000 }); }
  catch (e) { token400 = e.status; }
  cek('node tolak token salah → 401', token400 === 401, 'dapat ' + token400);

  anak.kill('SIGKILL');
  panelServer.close();

  console.log('\nHASIL AKHIR: ' + lulus + ' lulus, ' + gagal + ' gagal');
  process.exit(gagal === 0 ? 0 : 1);
})().catch((e) => {
  console.error('UJI GAGAL:', e.message);
  process.exit(1);
});
