'use strict';

/**
 * config/multiNode.js — satu-satunya tempat membaca flag MULTI_NODE.
 *
 * Default MATI. Selama mati, semua jalur lama harus persis seperti sebelumnya:
 * bot jalan di proses panel dan BotRunner memakai LocalRunner.
 *
 * Saat MULTI_NODE=1 ada dua peran:
 *   panel — menerima HTTP/UI, tidak menjalankan engine; semua aksi bot
 *           dikirim ke node lewat engine/nodeHub.
 *   node  — menjalankan engine, tanpa koneksi DB (data bot dikirim panel),
 *           dan mengirim event kembali ke panel.
 */

const nilai = String(process.env.MULTI_NODE || '0').trim();

const aktif = nilai === '1' || nilai.toLowerCase() === 'true';
const nodeId = String(process.env.NODE_ID || 'local').trim() || 'local';

const peran = !aktif ? 'panel' : (process.env.PERAN || (nodeId !== 'local' ? 'node' : 'panel'));
const panel = peran === 'panel';

// Token bersama panel ↔ node. Bukan kredensial DB, cuma kunci jalur RPC.
const token = String(process.env.NODE_TOKEN || '');
// Alamat node dari sisi panel.
const nodeUrl = String(process.env.NODE_URL || 'http://127.0.0.1:3101').replace(/\/+$/, '');
// Alamat panel dari sisi node (untuk kirim event nanti).
const hubUrl = String(process.env.HUB_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
// Alamat dengar node.
const host = String(process.env.NODE_HOST || '127.0.0.1');
const port = parseInt(process.env.NODE_PORT, 10) || 3101;

/**
 * Dipanggil di jalur yang benar-benar butuh RPC (bukan saat require), supaya
 * server tetap bisa start dan memberi pesan jelas kalau env kurang.
 */
function pastikanSiap() {
  if (!aktif) return;
  const kurang = [];
  if (token.length < 16) kurang.push('NODE_TOKEN (minimal 16 karakter)');
  if (panel && !nodeUrl) kurang.push('NODE_URL');
  if (!panel && !hubUrl) kurang.push('HUB_URL');
  if (kurang.length) {
    const e = new Error('MULTI_NODE=1 tapi env belum lengkap: ' + kurang.join(', '));
    e.status = 500;
    throw e;
  }
}

module.exports = { aktif, nodeId, peran, panel, token, nodeUrl, hubUrl, host, port, pastikanSiap };
