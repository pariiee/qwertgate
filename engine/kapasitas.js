'use strict';

/**
 * engine/kapasitas.js — ukur sendiri berapa RAM yang dipakai tiap bot, lalu
 * hitung sisa slot dari angka ukur itu (bukan tebakan 120 MB).
 *
 * Cara kerja:
 *   - tiap 5 menit dicatat satu sampel: RSS proses, MemAvailable, jumlah sesi
 *   - biaya per bot = kemiringan garis RSS vs jumlah sesi (regresi linear).
 *     Kalau sesi belum pernah berubah, dipakai rata-rata RSS/sesi — sengaja
 *     konservatif (lebih besar dari biaya marginal sebenarnya).
 *   - sisa slot = (MemAvailable - cadangan OS) / biaya per bot
 *
 * Memakai /proc/meminfo (MemAvailable), bukan os.freemem(): freemem tidak
 * menghitung cache, jadi di Linux angkanya kelihatan sesak padahal lega.
 * Kalau /proc tidak ada (dev di Windows), fallback ke os.*.
 */

const fs = require('fs');
const os = require('os');
const { activeBots } = require('./runtime');

const INTERVAL_MS      = 5 * 60 * 1000; // 5 menit
const MAKS_SAMPEL      = 288;           // 24 jam
const PER_BOT_DEFAULT  = 100;           // MB — dipakai sebelum ada bukti ukur
const PER_BOT_MIN      = 60;            // MB — ukur nyata ~45, sisakan ruang lonjakan
const PER_BOT_MAX      = 150;           // MB — di atas ini berarti ada masalah lain

// Cadangan buat OS + nginx + mysql + redis + panel. 15% RAM, minimal 256 MB.
const CADANGAN_MB = Math.max(256, Math.round((os.totalmem() / 1048576) * 0.15));

const sampel = []; // { t, rssMb, memAvailMb, memTotalMb, sesi }

function rssMb() {
  try {
    const m = fs.readFileSync('/proc/self/status', 'utf8').match(/VmRSS:\s+(\d+) kB/);
    if (m) return Math.round(Number(m[1]) / 1024);
  } catch { /* bukan Linux — pakai fallback di bawah */ }
  return Math.round(process.memoryUsage().rss / 1048576);
}

function memInfo() {
  try {
    const s = fs.readFileSync('/proc/meminfo', 'utf8');
    const ambil = (k) => {
      const m = s.match(new RegExp('^' + k + ':\\s+(\\d+) kB', 'm'));
      return m ? Math.round(Number(m[1]) / 1024) : null;
    };
    return {
      total:     ambil('MemTotal'),
      tersedia:  ambil('MemAvailable') ?? ambil('MemFree'),
    };
  } catch {
    return {
      total:    Math.round(os.totalmem() / 1048576),
      tersedia: Math.round(os.freemem() / 1048576),
    };
  }
}

function jumlahSesi() {
  return activeBots && typeof activeBots.size === 'number' ? activeBots.size : 0;
}

/** Catat satu sampel. Return sampelnya. */
function catatSampel() {
  const m = memInfo();
  const s = {
    t: Date.now(),
    rssMb: rssMb(),
    memAvailMb: m.tersedia,
    memTotalMb: m.total,
    sesi: jumlahSesi(),
  };
  sampel.push(s);
  if (sampel.length > MAKS_SAMPEL) sampel.shift();
  return s;
}

/**
 * Biaya RAM per bot (MB). Kemiringan regresi RSS vs sesi; kalau sesi belum
 * pernah berubah, pakai rata-rata RSS/sesi sebagai batas atas.
 */
function biayaPerBot() {
  const titik = sampel.filter((x) => x.sesi > 0);
  if (titik.length < 3) return PER_BOT_DEFAULT;

  const n   = titik.length;
  const sx  = titik.reduce((a, p) => a + p.sesi, 0);
  const sy  = titik.reduce((a, p) => a + p.rssMb, 0);
  const sxx = titik.reduce((a, p) => a + p.sesi * p.sesi, 0);
  const sxy = titik.reduce((a, p) => a + p.sesi * p.rssMb, 0);
  const den = n * sxx - sx * sx;

  let miring = den === 0 ? null : (n * sxy - sx * sy) / den;
  if (!miring || !isFinite(miring) || miring <= 0) miring = sy / Math.max(1, sx);

  const mb = Math.round(miring);
  return Math.min(PER_BOT_MAX, Math.max(PER_BOT_MIN, mb));
}

/** Angka kapasitas siap pakai (dipanggil endpoint & gate bikin bot). */
function hitung() {
  let terakhir = sampel[sampel.length - 1];
  if (!terakhir || Date.now() - terakhir.t > 60_000) terakhir = catatSampel();

  const perBotMb   = biayaPerBot();
  const sesiKini   = jumlahSesi();
  const sisaSlot   = Math.max(0, Math.floor((terakhir.memAvailMb - CADANGAN_MB) / perBotMb));

  return {
    sesi:          sesiKini,
    rssMb:         terakhir.rssMb,
    memTersediaMb: terakhir.memAvailMb,
    memTotalMb:    terakhir.memTotalMb,
    perBotMb,
    cadanganMb:    CADANGAN_MB,
    sisaSlot,
    maxSlot:       sesiKini + sisaSlot,
    jumlahSampel:  sampel.length,
    diperbarui:    new Date(terakhir.t).toISOString(),
  };
}

/** Cukup tidak untuk menyalakan bot baru sekarang? */
function cukupUntukBotBaru() {
  const k = hitung();
  return { ...k, cukup: k.sisaSlot > 0 };
}

let timer = null;

/** Mulai sampler. Aman dipanggil berkali-kali. */
function mulai(intervalMs = INTERVAL_MS) {
  if (timer) return;
  const awal = catatSampel();
  console.log(`[Kapasitas] sampler jalan — RSS ${awal.rssMb}MB, tersedia ${awal.memAvailMb}MB, ` +
              `sesi ${awal.sesi}, cadangan ${CADANGAN_MB}MB`);
  timer = setInterval(catatSampel, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
}

function berhenti() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = { mulai, berhenti, hitung, cukupUntukBotBaru, catatSampel, _sampel: sampel };
