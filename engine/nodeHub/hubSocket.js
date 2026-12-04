'use strict';

/**
 * engine/nodeHub/hubSocket.js — PANEL: satu soket per node, dua arah.
 *
 * Kenapa soket: node boleh di balik NAT/CGNAT atau IP-nya berubah-ubah. Dengan
 * node yang MENYAMBUNG KELUAR ke panel, panel tetap satu-satunya alamat publik
 * dan tidak ada port masuk yang perlu dibuka di VPS node.
 *
 * Yang dijaga:
 *   1. sambungan ditolak sebelum `upgrade` kalau tanda tangan/ts/nonce salah
 *      atau node tidak terdaftar (pakai tandaTangan.js yang sama dengan HTTP),
 *   2. SETIAP pesan ditandatangani (ts ±30 dtk + nonce sekali pakai), jadi
 *      soket yang sudah terbuka pun tidak bisa disisipi pesan asing,
 *   3. satu soket per node — sambungan baru menggantikan yang lama,
 *   4. permintaan tanpa jawaban diputus setelah TIMEOUT_MS,
 *   5. detak 30 dtk; node tanpa pong diputus supaya peta tidak basi.
 *
 * Lapisan ini hanya angkut. Aturan siapa-boleh-apa tetap di panel.js (`proses`):
 * allowlist store, cek kepemilikan botId, dsb.
 */

const { WebSocketServer } = require('ws');
const crypto = require('crypto');
const cfg = require('../../config/multiNode');
const tt = require('./tandaTangan');
const pesan = require('./soketPesan');
const { VERSI, BATAS_BODY } = require('./protokol');

const JALUR = pesan.JALUR;
const DETAK_MS = 30_000;
const TIMEOUT_MS = 15_000;

const bingkai = new Map(); // nodeId → { ws, ip, sejak, hidup, menunggu: Map }
let wss = null;
let detak = null;
let urut = 0;

function galat(status, teks) { return pesan.galat(status, teks); }

function ambilKunci(nodeId) {
  try { return tt.kunciNode(cfg.token, nodeId); } catch { return null; }
}

function siap(nodeId) {
  const b = bingkai.get(String(nodeId));
  return !!(b && b.hidup && b.ws.readyState === 1);
}

function daftar() {
  return [...bingkai.entries()].map(([nodeId, b]) => ({
    nodeId, ip: b.ip, sejak: b.sejak, siap: siap(nodeId), menunggu: b.menunggu.size,
  }));
}

/**
 * Panggil satu op DI NODE lewat soket. Menolak 503 kalau node tidak tersambung —
 * pemanggil (panelClient) lalu memakai jalur HTTP/tunnel sebagai cadangan.
 */
function panggilNode(nodeId, op, args = {}, timeoutMs = TIMEOUT_MS) {
  const id = String(nodeId);
  const b = bingkai.get(id);
  if (!b || !b.hidup || b.ws.readyState !== 1) {
    return Promise.reject(galat(503, 'Node ' + id + ' tidak tersambung'));
  }
  const kunci = ambilKunci(id);
  if (!kunci) return Promise.reject(galat(500, 'Kunci node tidak tersedia'));

  const idPesan = 'p' + (++urut).toString(36) + crypto.randomBytes(3).toString('hex');
  let teks;
  try {
    teks = pesan.bungkus(kunci, { v: VERSI, id: idPesan, op: String(op), args: args || {} });
  } catch (e) {
    return Promise.reject(e);
  }

  return new Promise((resolve, reject) => {
    const selesai = (err, hasil) => {
      const p = b.menunggu.get(idPesan);
      if (!p) return;
      clearTimeout(p.timer);
      b.menunggu.delete(idPesan);
      if (err) reject(err); else resolve(hasil);
    };
    const timer = setTimeout(() => selesai(galat(504, 'Node tidak menjawab tepat waktu')), timeoutMs);
    b.menunggu.set(idPesan, { resolve, reject, timer, selesai });
    try {
      b.ws.send(teks, (err) => { if (err) selesai(galat(503, 'Gagal mengirim ke node')); });
    } catch {
      selesai(galat(503, 'Gagal mengirim ke node'));
    }
  });
}

/**
 * Pasang di server HTTP panel.
 * @param {import('http').Server} server
 * @param {object} opsi { proses, nodeTerdaftar, ambilKunci, pemilikBot }
 */
function pasang(server, opsi = {}) {
  if (wss) return wss;

  const terdaftar = opsi.nodeTerdaftar || ((id) => require('./panel').nodeTerdaftarDariDb(id));
  const proses = opsi.proses || ((isi, nodeId, o) => require('./panel').proses(isi, nodeId, o));

  wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: BATAS_BODY + 4096,
  });

  server.on('upgrade', (req, socket, head) => {
    let jalur = '';
    try { jalur = String(req.url || '').split('?')[0]; } catch { /* biarkan ditolak */ }
    // Bukan jalur kita: penangan upgrade lain (UI panel) yang urus.
    if (jalur !== JALUR) return;

    let u;
    try { u = new URL(req.url, 'http://panel'); } catch { socket.destroy(); return; }
    const nodeId = String(u.searchParams.get('id') || '').trim();
    const ip = (req.socket && req.socket.remoteAddress) || '-';
    const hdr = {
      'x-node-id': nodeId,
      'x-node-ts': String(u.searchParams.get('ts') || ''),
      'x-node-nonce': String(u.searchParams.get('nonce') || ''),
      'x-node-signature': String(u.searchParams.get('sig') || ''),
    };

    (async () => {
      if (!nodeId) throw galat(401, 'Node tanpa id');
      if (!(await terdaftar(nodeId))) throw galat(401, 'Node tidak terdaftar');
      tt.verifikasiPermintaan({
        hdr, method: 'GET', path: JALUR, bodyBuf: Buffer.alloc(0), ip,
        ambilKunci: opsi.ambilKunci || ambilKunci,
      });
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, nodeId, ip));
    })().catch((e) => {
      tt.catatTolak('soket ditolak: ' + e.message, { nodeId, ip });
      try { socket.write('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'); } catch { /* sudah tertutup */ }
      socket.destroy();
    });
  });

  wss.on('connection', (ws, req, nodeId, ip) => {
    const lama = bingkai.get(nodeId);
    if (lama && lama.ws !== ws) {
      try { lama.ws.close(4001, 'digantikan sambungan baru'); } catch { /* sudah tertutup */ }
      for (const p of lama.menunggu.values()) p.selesai(galat(503, 'Node tersambung ulang'));
    }

    const b = { ws, ip, sejak: Date.now(), hidup: true, menunggu: new Map() };
    bingkai.set(nodeId, b);
    const kunci = ambilKunci(nodeId);
    console.log('[nodeHub/soket] tersambung node=' + nodeId + ' ip=' + ip);

    ws.on('pong', () => { b.hidup = true; });
    ws.on('error', () => { /* ditangani di close */ });

    ws.on('message', async (data) => {
      let isi;
      try {
        if (!kunci) throw galat(500, 'Kunci node tidak tersedia');
        isi = pesan.buka(String(data), kunci, nodeId, ip);
      } catch (e) {
        // Pesan tidak sah: soket yang sah tidak perlu dilanjutkan.
        tt.catatTolak('soket: pesan ditolak (' + e.message + ')', { nodeId, ip });
        try { ws.close(4003, 'pesan ditolak'); } catch { /* sudah tertutup */ }
        return;
      }

      const idPesan = String(isi.id || '');

      // Balasan untuk permintaan panel: id berawalan 'p'
      if (idPesan.startsWith('p')) {
        const p = b.menunggu.get(idPesan);
        if (!p) return; // sudah timeout, abaikan
        if (isi.ok === true) return p.selesai(null, isi.hasil);
        return p.selesai(galat(Number(isi.status) || 502, isi.pesan || 'Node menolak permintaan'));
      }

      // Permintaan dari node (store/event/ping): id berawalan 'n'
      try {
        const out = await proses(isi, nodeId, { ip, method: 'SOCKET', path: JALUR, pemilikBot: opsi.pemilikBot });
        const balasan = { id: idPesan, ok: out.body.ok === true, status: out.status };
        if (out.body.ok === true) balasan.hasil = out.body.hasil;
        else balasan.pesan = out.body.pesan;
        ws.send(pesan.bungkus(kunci, balasan));
      } catch (e) {
        try {
          ws.send(pesan.bungkus(kunci, { id: idPesan, ok: false, status: e.status || 500, pesan: e.message }));
        } catch { /* soket sudah tertutup */ }
      }
    });

    ws.on('close', () => {
      if (bingkai.get(nodeId) !== b) return;
      bingkai.delete(nodeId);
      for (const p of b.menunggu.values()) p.selesai(galat(503, 'Node memutus sambungan'));
      console.log('[nodeHub/soket] terputus node=' + nodeId);
    });
  });

  detak = setInterval(() => {
    for (const [nodeId, b] of bingkai) {
      if (!b.hidup) {
        tt.catatTolak('soket: tanpa pong, diputus', { nodeId, ip: b.ip });
        try { b.ws.terminate(); } catch { /* sudah mati */ }
        continue;
      }
      b.hidup = false;
      try { b.ws.ping(); } catch { b.hidup = false; }
    }
  }, DETAK_MS);
  if (typeof detak.unref === 'function') detak.unref();

  return wss;
}

module.exports = { JALUR, pasang, panggilNode, siap, daftar, _bingkai: bingkai };
