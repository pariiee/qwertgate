'use strict';

/**
 * test/uji-node-soket.js — uji offline jalur soket panel↔node.
 *
 * Tidak menyentuh DB dan tidak memakai WhatsApp. Yang diuji di sini:
 *   1. node menyambung keluar dan panel mengenalinya
 *   2. panel → node (op bot) dua arah lewat satu soket
 *   3. node → panel (store/event)
 *   4. sambungan dengan tanda tangan palsu DITOLAK
 *   5. pesan yang diubah setelah ditandatangani diputus
 *   6. node menyambung ulang sendiri setelah soket diputus panel
 *
 * Jalankan: node test/uji-node-soket.js   (harus EXIT=0)
 */

const http = require('http');
const crypto = require('crypto');

const hasil = [];
function cek(nama, lulus, info) {
  hasil.push({ nama, lulus: !!lulus });
  console.log((lulus ? 'OK   ' : 'GAGAL') + '  ' + nama + (info ? '  [' + info + ']' : ''));
}
const tunggu = (ms) => new Promise((r) => setTimeout(r, ms));
async function sampai(fn, batasMs = 5000, langkah = 50) {
  const akhir = Date.now() + batasMs;
  while (Date.now() < akhir) { if (fn()) return true; await tunggu(langkah); }
  return false;
}

(async () => {
  // Panel dulu: port harus diketahui sebelum cfg dibaca.
  const server = http.createServer((req, res) => { res.writeHead(404).end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const ttAwal = require('../engine/nodeHub/tandaTangan');
  const master = 'token-uji-soket-' + crypto.randomBytes(8).toString('hex');
  process.env.MULTI_NODE = '1';
  process.env.PERAN = 'node';
  process.env.NODE_ID = 'node-uji';
  process.env.NODE_TOKEN = master;
  // Sama seperti hasil pasang-node.sh: node hanya memegang kunci turunan, bukan master.
  process.env.NODE_KEY = ttAwal.kunciNode(master, 'node-uji').toString('base64');
  process.env.NODE_PORT = '0';
  process.env.HUB_URL = 'http://127.0.0.1:' + port;

  const cfg = require('../config/multiNode');
  const hub = require('../engine/nodeHub/hubSocket');
  const dialer = require('../engine/nodeHub/dialer');
  const tt = require('../engine/nodeHub/tandaTangan');
  const WebSocket = require('ws');

  // ── panel ────────────────────────────────────────────────────────────────
  const dipanggilPanel = [];
  hub.pasang(server, {
    nodeTerdaftar: (id) => id === cfg.nodeId,
    proses: async (isi, nodeId) => {
      dipanggilPanel.push({ op: isi.op, nodeId });
      if (isi.op === 'event') return { status: 200, body: { ok: true, hasil: { diterima: true } } };
      return { status: 404, body: { ok: false, pesan: 'op tidak dikenal' } };
    },
  });

  // ── node ─────────────────────────────────────────────────────────────────
  const dipanggilNode = [];
  const layaniNode = async (op, args) => {
    dipanggilNode.push({ op, args });
    if (op === 'ping') return { pong: true, nodeId: cfg.nodeId };
    if (op === 'info') return { nodeId: cfg.nodeId, pid: process.pid };
    throw Object.assign(new Error('op tidak dikenal: ' + op), { status: 404 });
  };

  dialer.mulai({ layani: layaniNode });

  cek('node tersambung ke panel', await sampai(() => hub.siap(cfg.nodeId)), 'siap=' + hub.siap(cfg.nodeId));
  cek('panel melihat 1 node', hub.daftar().length === 1, JSON.stringify(hub.daftar()));

  // 2. panel → node
  const r1 = await hub.panggilNode(cfg.nodeId, 'ping', {});
  cek('panel→node ping', r1 && r1.pong === true && dipanggilNode.length === 1, JSON.stringify(r1));

  const r2 = await hub.panggilNode(cfg.nodeId, 'info', { a: 1 });
  cek('panel→node info + args utuh', r2 && r2.nodeId === cfg.nodeId, JSON.stringify(r2));

  // op tak dikenal → galat dengan status, bukan menggantung
  let galatOp = null;
  try { await hub.panggilNode(cfg.nodeId, 'tidak.ada', {}); } catch (e) { galatOp = e; }
  cek('op tak dikenal ditolak rapi', galatOp && galatOp.status === 404, galatOp && galatOp.message);

  // 3. node → panel
  const r3 = await dialer.panggilPanel('event', { ev: { jenis: 'log' } }, 5000);
  cek('node→panel event', r3 && r3.diterima === true && dipanggilPanel.some((x) => x.op === 'event'), JSON.stringify(r3));

  // 4. tanda tangan palsu → sambungan ditolak
  const urlPalsu = 'ws://127.0.0.1:' + port + '/node-socket?id=' + cfg.nodeId +
    '&ts=' + Date.now() + '&nonce=' + crypto.randomBytes(16).toString('hex') + '&sig=' + 'a'.repeat(64);
  const ditolak = await new Promise((resolve) => {
    const ws = new WebSocket(urlPalsu);
    let kode = null;
    ws.on('open', () => { kode = 'terbuka'; ws.close(); resolve(kode); });
    ws.on('unexpected-response', (req, res) => { kode = 'http-' + res.statusCode; resolve(kode); });
    ws.on('error', (e) => { if (kode === null) { kode = 'error'; resolve(kode); } });
    setTimeout(() => resolve(kode === null ? 'diam' : kode), 3000);
  });
  cek('sambungan bertanda tangan palsu ditolak', ditolak !== 'terbuka' && ditolak !== 'diam', String(ditolak));

  // 5. pesan diubah setelah ditandatangani → soket diputus
  const kunci = cfg.kunciNode;
  const isi = JSON.stringify({ v: 1, id: 'pzzz', op: 'ping', args: {} });
  const ts = Date.now();
  const nonce = crypto.randomBytes(16).toString('hex');
  const sig = tt.tandaTangan(kunci, {
    method: 'GET', path: '/node-socket', ts, nonce, bodyBuf: Buffer.alloc(0),
  });
  // soket kedua dengan id lain supaya tidak menendang soket utama… tetap menendang
  // (satu soket per node), jadi uji ini dijalankan paling akhir sebelum reconnect.
  const wsUbah = new WebSocket('ws://127.0.0.1:' + port + '/node-socket?id=' + cfg.nodeId +
    '&ts=' + ts + '&nonce=' + nonce + '&sig=' + sig);
  const putus = await new Promise((resolve) => {
    let kode = null;
    let galatWs = '';
    wsUbah.on('open', () => {
      // Kirim isi yang berbeda dari yang ditandatangani.
      const dPalsu = isi.replace('"ping"', '"drop"');
      wsUbah.send(JSON.stringify({ v: 1, d: dPalsu, ts: Date.now(), nonce: crypto.randomBytes(16).toString('hex'), sig }));
    });
    wsUbah.on('close', (k) => { kode = 'close-' + k; resolve(kode); });
    wsUbah.on('error', (e) => { galatWs = e.message; }); // jangan menyerah: tunggu 'close'
    setTimeout(() => resolve(kode === null ? ('diam' + (galatWs ? '/' + galatWs : '')) : kode), 3000);
  });
  cek('pesan yang diubah diputus (4003)', putus === 'close-4003', String(putus));

  // node harus menyambung ulang sendiri setelah soket utamanya kena tendang
  const pulih = await sampai(() => hub.siap(cfg.nodeId), 8000, 100);
  cek('node menyambung ulang otomatis', pulih, 'siap=' + hub.siap(cfg.nodeId));
  const r4 = await hub.panggilNode(cfg.nodeId, 'ping', {});
  cek('setelah pulih panel→node jalan lagi', r4 && r4.pong === true, JSON.stringify(r4));

  // 6. putus dari sisi panel → sambung ulang
  for (const b of hub._bingkai.values()) { try { b.ws.terminate(); } catch { /* sudah mati */ } }
  const pulih2 = await sampai(() => hub.siap(cfg.nodeId), 8000, 100);
  cek('sambung ulang setelah diputus panel', pulih2, 'siap=' + hub.siap(cfg.nodeId));

  dialer.stop();
  await tunggu(100);
  server.close();
  const gagal = hasil.filter((h) => !h.lulus).length;
  console.log('\n' + (hasil.length - gagal) + '/' + hasil.length + ' lulus');
  process.exit(gagal === 0 ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
