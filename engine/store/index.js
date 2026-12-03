'use strict';

/**
 * engine/store/index.js — pintu tunggal akses data untuk engine dan plugin.
 *
 * MULTI_NODE=0  → LocalStore (SQL lokal, perilaku sama seperti sebelum refactor).
 * MULTI_NODE=1 + peran panel → LocalStore (panel pemilik DB).
 * MULTI_NODE=1 + peran node  → RemoteStore (RPC ke panel). Node tidak pernah
 *                 membuka koneksi DB sendiri.
 *
 * Pemakaian:
 *   const { db } = require('../store');
 *   await db.bot.setStatus(id, 'connected');
 *
 * Dilarang menulis SQL di luar engine/store/ — dijaga scripts/cek-sql.js.
 */

const multiNode = require('../../config/multiNode');

let impl = null;

function muat() {
  if (impl) return impl;
  if (multiNode.aktif && !multiNode.panel) {
    impl = require('./remote');
    return impl;
  }
  impl = require('./local');
  return impl;
}

// Proxy supaya `require` di atas file tidak langsung menembak DB,
// dan MULTI_NODE=1 tetap gagal saat operasi pertama dipakai.
const db = new Proxy({}, {
  get(_t, nama) {
    const nyata = impl || muat();
    if (!nyata) throw new Error('Store belum tersedia');
    return nyata[nama];
  },
});

const api = {
  db,
  tipe: () => (multiNode.aktif && !multiNode.panel ? 'remote' : 'local'),
};

// Metrik per operasi (Tahap 0e butir E): dibaca GET /api/sistem/store-profil.
module.exports = require('./storeMetrik').instrumen(api);
