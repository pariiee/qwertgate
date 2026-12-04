'use strict';

/**
 * engine/nodeHub/dialer.js — sisi NODE: menyambung KELUAR ke panel.
 *
 * Ini yang membuat penambahan VPS jadi ringan: node tidak perlu alamat publik,
 * port terbuka, tunnel, atau DNS sendiri. Cukup HUB_URL + NODE_KEY.
 *
 * Alur:
 *   - dial ke wss://<panel>/node-socket?id=…&ts=…&nonce=…&sig=… (sig atas body kosong)
 *   - panel memutus kalau tanda tangan salah / node tidak terdaftar
 *   - satu soket dipakai dua arah: panel→node (op bot) dan node→panel (store/event)
 *   - putus → sambung ulang dengan jeda berlipat 1s..30s + jitter
 */

const WebSocket = require('ws');
const crypto = require('crypto');
const cfg = require('../../config/multiNode');
const tt = require('./tandaTangan');
const pesan = require('./soketPesan');

const TIMEOUT_MS = 15000;
const JEDA_MIN = 1000;
const JEDA_MAKS = 30000;

let soket = null;
let tersambung = false;
let berhenti = true;
let jeda = JEDA_MIN;
let pewaktu = null;
let urut = 0;
let layani = null;
let galatTerakhir = '';
const menunggu = new Map(); // id → {resolve, reject, timer}

function siap() { return tersambung && !!soket && soket.readyState === WebSocket.OPEN; }

function urlSambung() {
  const dasar = cfg.hubUrl.replace(/\/+$/, '');
  const wsDasar = dasar.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  const ts = Date.now();
  const nonce = crypto.randomBytes(16).toString('hex');
  const sig = tt.tandaTangan(cfg.kunciNode, {
    method: 'GET', path: pesan.JALUR, ts, nonce, bodyBuf: Buffer.alloc(0),
  });
  const q = new URLSearchParams({ id: cfg.nodeId, ts: String(ts), nonce, sig });
  return wsDasar + pesan.JALUR + '?' + q.toString();
}

function gagalkanSemua(alasan) {
  for (const [, p] of menunggu) {
    clearTimeout(p.timer);
    p.reject(pesan.galat(503, alasan));
  }
  menunggu.clear();
}

async function terima(data) {
  let isi;
  try {
    isi = pesan.buka(String(data), cfg.kunciNode, cfg.nodeId, 'panel');
  } catch (e) {
    // Pesan asing di soket yang sah: putus. Sambungan akan dibuat ulang.
    tt.catatTolak('soket node: pesan ditolak (' + e.message + ')', { nodeId: cfg.nodeId });
    try { soket.close(4003, 'pesan ditolak'); } catch { /* sudah tertutup */ }
    return;
  }

  const idPesan = String(isi.id || '');

  // Balasan untuk permintaan node: 'n…'
  if (idPesan.startsWith('n')) {
    const p = menunggu.get(idPesan);
    if (!p) return;
    menunggu.delete(idPesan);
    clearTimeout(p.timer);
    if (isi.ok === true) return p.resolve(isi.hasil);
    return p.reject(pesan.galat(Number(isi.status) || 502, isi.pesan || 'Panel menolak permintaan'));
  }

  // Permintaan dari panel: 'p…'
  try {
    if (typeof layani !== 'function') throw pesan.galat(503, 'Pelaksana node belum siap');
    const hasil = await layani(isi.op, isi.args || {});
    if (siap()) soket.send(pesan.bungkus(cfg.kunciNode, { id: idPesan, ok: true, hasil }));
  } catch (e) {
    try {
      if (siap()) {
        soket.send(pesan.bungkus(cfg.kunciNode, {
          id: idPesan, ok: false, status: e.status || 500, pesan: e.message,
        }));
      }
    } catch { /* soket sudah tertutup */ }
  }
}

function jadwalkan() {
  if (berhenti) return;
  clearTimeout(pewaktu);
  const jitter = Math.floor(Math.random() * 400);
  pewaktu = setTimeout(sambung, jeda + jitter);
  if (typeof pewaktu.unref === 'function') pewaktu.unref();
  jeda = Math.min(jeda * 2, JEDA_MAKS);
}

function sambung() {
  if (berhenti) return;
  let url;
  try {
    cfg.pastikanSiap();
    url = urlSambung();
  } catch (e) {
    console.error('[nodeHub] tidak bisa menyambung: ' + e.message);
    return jadwalkan();
  }

  const ws = new WebSocket(url, { handshakeTimeout: 10000, perMessageDeflate: false });
  soket = ws;

  ws.on('open', () => {
    tersambung = true;
    jeda = JEDA_MIN;
    galatTerakhir = '';
    console.log('[nodeHub] tersambung ke panel ' + cfg.hubUrl + ' sebagai ' + cfg.nodeId);
  });

  ws.on('message', (data) => { terima(data); });

  ws.on('close', (kode) => {
    const sebelumnya = tersambung;
    tersambung = false;
    gagalkanSemua('Sambungan ke panel terputus');
    if (sebelumnya) console.warn('[nodeHub] sambungan panel tertutup (kode ' + kode + '), mencoba lagi');
    jadwalkan();
  });

  ws.on('error', (e) => {
    // Satu pesan per kondisi, jangan banjir log saat panel mati.
    if (e.message !== galatTerakhir) {
      galatTerakhir = e.message;
      console.warn('[nodeHub] soket: ' + e.message);
    }
  });
}

/** Panggil satu op di PANEL lewat soket. */
function panggilPanel(op, args = {}, timeoutMs = TIMEOUT_MS) {
  if (!siap()) return Promise.reject(pesan.galat(503, 'Soket ke panel belum tersambung'));
  const idPesan = 'n' + (++urut).toString(36) + crypto.randomBytes(3).toString('hex');
  let teks;
  try {
    teks = pesan.bungkus(cfg.kunciNode, { v: 1, id: idPesan, op: String(op), args: args || {} });
  } catch (e) {
    return Promise.reject(e);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      menunggu.delete(idPesan);
      reject(pesan.galat(504, 'Panel tidak menjawab tepat waktu'));
    }, timeoutMs);
    menunggu.set(idPesan, { resolve, reject, timer });
    try {
      soket.send(teks, (err) => {
        if (!err) return;
        const p = menunggu.get(idPesan);
        if (!p) return;
        menunggu.delete(idPesan);
        clearTimeout(p.timer);
        p.reject(pesan.galat(503, 'Gagal mengirim ke panel'));
      });
    } catch {
      const p = menunggu.get(idPesan);
      if (p) {
        menunggu.delete(idPesan);
        clearTimeout(p.timer);
        p.reject(pesan.galat(503, 'Gagal mengirim ke panel'));
      }
    }
  });
}

/**
 * Mulai menyambung (idempoten).
 * @param {{layani: (op: string, args: object) => Promise<any>}} opsi
 */
function mulai(opsi = {}) {
  if (typeof opsi.layani === 'function') layani = opsi.layani;
  if (!berhenti) return { siap, panggilPanel, stop, mulai };
  berhenti = false;
  jeda = JEDA_MIN;
  sambung();
  return { siap, panggilPanel, stop, mulai };
}

function stop() {
  berhenti = true;
  clearTimeout(pewaktu);
  gagalkanSemua('Soket dihentikan');
  tersambung = false;
  try { if (soket) soket.close(1000, 'berhenti'); } catch { /* sudah tertutup */ }
}

module.exports = { mulai, stop, siap, panggilPanel, urlSambung, _menunggu: menunggu };
