'use strict';

/**
 * engine/store/storeMetrik.js — metrik per operasi store (Tahap 0e/E).
 *
 * Dipasang dengan membungkus ekspor store:
 *   module.exports = require('./storeMetrik').instrumen(store)
 *
 * Biaya: satu panggilan process.hrtime.bigint() sebelum & sesudah tiap operasi.
 * Tidak menyimpan argumen, tidak menyentuh DB, tidak menahan referensi.
 *
 * Catatan deviasi dari draf: metodenya dipanggil dengan `penerima` (receiver
 * proxy), bukan `this` (yang di dalam trap berisi objek handler). Store punya
 * metode yang memakai `this.kunci/this.commit` (rpg.transaksi); dengan `this`
 * handler, panggilan itu pecah. Dengan receiver, `this.` tetap lewat proxy dan
 * ikut terukur.
 */

const data = new Map();
const mulai = Date.now();
const PENANDA_GRUP = Symbol.for('store.namespace');

function catat(nama, ms, galat) {
  let x = data.get(nama);
  if (!x) { x = { n: 0, ms: 0, maks: 0, galat: 0 }; data.set(nama, x); }
  x.n++; x.ms += ms; if (ms > x.maks) x.maks = ms; if (galat) x.galat++;
}

function instrumen(obj, awalan = '') {
  return new Proxy(obj, {
    get(target, kunci, penerima) {
      const v = Reflect.get(target, kunci, penerima);
      if (typeof kunci !== 'string') return v;
      const nama = awalan + kunci;
      if (v && v[PENANDA_GRUP]) return instrumen(v, nama + '.');
      if (typeof v === 'function') {
        return function (...args) {
          const t0 = process.hrtime.bigint();
          const selesai = (g) => catat(nama, Number(process.hrtime.bigint() - t0) / 1e6, g);
          let hasil;
          try { hasil = v.apply(penerima, args); } catch (e) { selesai(true); throw e; }
          if (hasil && typeof hasil.then === 'function') {
            return hasil.then((r) => { selesai(false); return r; }, (e) => { selesai(true); throw e; });
          }
          selesai(false); return hasil;
        };
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) return instrumen(v, nama + '.');
      return v;
    }
  });
}

function ringkas(top = 40) {
  const menit = Math.max(1 / 60, (Date.now() - mulai) / 60000);
  return [...data]
    .map(([op, x]) => ({
      op,
      jumlah: x.n,
      perMenit: +(x.n / menit).toFixed(2),
      rataMs: +(x.ms / x.n).toFixed(2),
      maksMs: +x.maks.toFixed(1),
      galat: x.galat,
    }))
    .sort((a, b) => b.jumlah - a.jumlah)
    .slice(0, top);
}

module.exports = { instrumen, ringkas, mulai };
