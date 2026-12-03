'use strict';

/**
 * config/multiNode.js — satu-satunya tempat membaca flag MULTI_NODE.
 *
 * Default MATI. Selama mati, semua jalur lama harus persis seperti sebelumnya:
 * bot jalan di proses panel dan BotRunner memakai LocalRunner.
 */

const nilai = String(process.env.MULTI_NODE || '0').trim();

const aktif = nilai === '1' || nilai.toLowerCase() === 'true';
const nodeId = String(process.env.NODE_ID || 'local').trim() || 'local';

let peringatanSudah = false;
function pastikanSiap() {
  if (aktif && !peringatanSudah) {
    peringatanSudah = true;
    // Tahap 1 belum dipasang. Lebih jujur menolak daripada pura-pura jalan.
    const e = new Error('MULTI_NODE=1 tapi NodeHub belum dipasang (Tahap 1 belum dikerjakan).');
    e.status = 500;
    throw e;
  }
}

// Peran proses. Saat MULTI_NODE=0 semuanya panel (kondisi sekarang).
// Nanti: panel jalan MULTI_NODE=1 tanpa NODE_ID, node jalan dengan NODE_ID sendiri.
const peran = !aktif ? 'panel' : (process.env.PERAN || (nodeId !== 'local' ? 'node' : 'panel'));
const panel = peran === 'panel';

module.exports = { aktif, nodeId, peran, panel, pastikanSiap };
