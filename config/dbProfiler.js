'use strict';

/**
 * Profiler query DB — hitung jumlah, total ms, dan maks ms per bentuk query.
 * Dipasang di config/database.js (bungkus(pool)) supaya angka asli dari produksi
 * yang dipakai, bukan tebakan.
 *
 * Catatan: query lewat pool.getConnection() (transaksi) TIDAK ikut terhitung,
 * karena yang dibungkus hanya pool.query/pool.execute.
 */

const data = new Map();
const mulai = Date.now();
const MAKS_KUNCI = 500;

function tag(sql) {
  const s = typeof sql === 'string' ? sql : (sql && sql.sql) || '';
  return s.replace(/\s+/g, ' ').replace(/'[^']*'|"[^"]*"|\b\d+\b/g, '?').slice(0, 90);
}

function catat(k, ms) {
  let x = data.get(k);
  if (!x) {
    if (data.size >= MAKS_KUNCI) k = '(lainnya)';
    x = data.get(k) || { n: 0, ms: 0, maks: 0 };
    data.set(k, x);
  }
  x.n++; x.ms += ms; if (ms > x.maks) x.maks = ms;
}

function bungkus(pool) {
  for (const m of ['query', 'execute']) {
    const asli = pool[m] && pool[m].bind(pool);
    if (!asli) continue;
    pool[m] = async (sql, ...rest) => {
      const t0 = process.hrtime.bigint();
      try { return await asli(sql, ...rest); }
      finally { catat(tag(sql), Number(process.hrtime.bigint() - t0) / 1e6); }
    };
  }
  return pool;
}

function ringkas(top = 30) {
  const menit = Math.max(1 / 60, (Date.now() - mulai) / 60000);
  return [...data].map(([sql, x]) => ({
    sql,
    jumlah: x.n,
    perMenit: +(x.n / menit).toFixed(2),
    rataMs: +(x.ms / x.n).toFixed(2),
    maksMs: +x.maks.toFixed(1),
  })).sort((a, b) => b.jumlah - a.jumlah).slice(0, top);
}

module.exports = { bungkus, ringkas, tag, mulai };
