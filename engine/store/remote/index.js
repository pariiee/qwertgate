'use strict';

/**
 * engine/store/remote/index.js — Store sisi NODE.
 *
 * Bentuknya sama dengan LocalStore: `db.bot.list()`, `db.rpg.terdaftar(...)`,
 * dst. Bedanya setiap panggilan jadi satu RPC ke panel, karena node tidak
 * membuka koneksi DB sama sekali.
 *
 * Kenapa Proxy, bukan tulis ulang 122 fungsi: kontrak `db.*` sudah dipakai
 * engine dan plugin. Proxy membuat nama operasi apa pun ikut otomatis, dan
 * panel tetap yang memutuskan sah/tidaknya (allowlist di nodeHub/panel.js).
 * Jadi tidak ada daftar kedua yang bisa ketinggalan saat store bertambah.
 *
 * `then` sengaja mengembalikan undefined supaya `await db.bot.list()` tidak
 * mengira proxy ini promise.
 */

const { panggilPanel } = require('../../nodeHub/panelClient');

const TIMEOUT_STORE_MS = 15000;

// Penanda "ini grup, bukan method". Proxy yang targetnya fungsi terlihat
// seperti fungsi bagi pembungkus metrik (storeMetrik), jadi tanpa penanda
// `db.sistem` dibungkus sebagai method dan `db.sistem.ping` hilang.
const PENANDA_GRUP = Symbol.for('store.namespace');

function panggilStore(jalur, args) {
  return panggilPanel('store', {
    domain: jalur[0],
    op: jalur.slice(1).join('.'),
    args,
  }, TIMEOUT_STORE_MS);
}

function simpul(jalur) {
  const panggil = (...args) => panggilStore(jalur, args);
  return new Proxy(panggil, {
    get(_t, nama) {
      if (nama === PENANDA_GRUP) return true;
      if (typeof nama !== 'string') return undefined;
      if (nama === 'then' || nama === 'toJSON' || nama === 'inspect') return undefined;
      return simpul([...jalur, nama]);
    },
    apply(_t, _thisArg, args) {
      return panggilStore(jalur, args);
    },
  });
}

module.exports = simpul([]);
