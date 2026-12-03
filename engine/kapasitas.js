'use strict';
/**
 * Kapasitas server realtime: berapa slot bot baru yang masih aman.
 * slot = min(slot_RAM, slot_CPU/event-loop, slot_env) - bot yang sedang start
 * Turun cepat, naik pelan: slot yang dipakai gate = nilai terkecil dari N sampel terakhir.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { monitorEventLoopDelay } = require('perf_hooks');

const MB = 1024 * 1024;
const CFG = {
  intervalMs: 2000,                 // sampling
  heartbeatMs: 10000,               // paksa kirim update walau tidak berubah (dashboard tetap segar)
  cadanganMB: Number(process.env.CADANGAN_MB) || 900,        // RAM yang disisakan untuk OS
  baselineAwalMB: Number(process.env.BASELINE_MB) || 80,     // RSS app tanpa bot (dikalibrasi otomatis saat 0 bot)
  perBotAwalMB: 120,
  perBotMinMB: 60,
  perBotMaksMB: 200,
  loopP95MaksMs: Number(process.env.LOOP_P95_MAKS_MS) || 100,
  loadMaks: Number(process.env.LOAD_MAKS) || 0.8,            // x jumlah core
  alpha: 0.2,                       // EWMA: makin kecil makin halus
  riwayat: 5,                       // gate memakai nilai minimum 5 sampel terakhir
  simpanMs: 5 * 60 * 1000,
  fileState: path.join(__dirname, '..', 'data', 'kapasitas.json')
};

const ewma = (prev, x, a = CFG.alpha) => (prev == null ? x : a * x + (1 - a) * prev);
const jepit = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function bacaFile(p) { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return null; } }

// RAM yang benar-benar tersedia untuk proses ini: min(MemAvailable host, sisa jatah cgroup)
function memTersediaMB() {
  let host = os.freemem();
  const mi = bacaFile('/proc/meminfo');
  const m = mi && /MemAvailable:\s+(\d+) kB/.exec(mi);
  if (m) host = Number(m[1]) * 1024;

  let cg = Infinity;
  const v2max = bacaFile('/sys/fs/cgroup/memory.max');
  if (v2max && v2max !== 'max') {
    const cur = Number(bacaFile('/sys/fs/cgroup/memory.current'));
    if (Number.isFinite(cur)) cg = Math.max(0, Number(v2max) - cur);
  } else if (!v2max) {                                    // cgroup v1
    const lim = Number(bacaFile('/sys/fs/cgroup/memory/memory.limit_in_bytes'));
    const use = Number(bacaFile('/sys/fs/cgroup/memory/memory.usage_in_bytes'));
    if (Number.isFinite(lim) && lim < 2 ** 60 && Number.isFinite(use)) cg = Math.max(0, lim - use);
  }
  return Math.min(host, cg) / MB;
}

// Beban CPU "per core" versi container.
// os.loadavg() di LXC menjawab beban KERNEL HOST, bukan container ini —
// terukur load 4.6/3 core saat bot idle (slot jadi 0 terus). Jadi pakai laju
// pemakaian CPU cgroup (cpu.stat usage_usec; v1: cpuacct.usage) dibagi jatah
// core (cpu.max kalau di-quota, kalau "max" pakai jumlah core).
let _cpuSampel = null;
function bebanPerCore() {
  const cores = Math.max(1, os.cpus().length);
  let kuota = cores;
  const cm = bacaFile('/sys/fs/cgroup/cpu.max');
  if (cm) {
    const [q, p] = cm.split(/\s+/);
    if (q !== 'max' && Number(q) > 0 && Number(p) > 0) kuota = Number(q) / Number(p);
  }

  let usageSec = null;
  const stat = bacaFile('/sys/fs/cgroup/cpu.stat');
  if (stat) {
    const m = /usage_usec\s+(\d+)/.exec(stat);
    if (m) usageSec = Number(m[1]) / 1e6;
  } else {
    const ns = Number(bacaFile('/sys/fs/cgroup/cpuacct/cpuacct.usage'));
    if (Number.isFinite(ns)) usageSec = ns / 1e9;
  }
  if (usageSec == null) return os.loadavg()[0] / cores;   // cgroup tak terbaca

  const kini = Date.now() / 1000;
  const lalu = _cpuSampel;
  _cpuSampel = { usageSec, kini };
  if (!lalu) return 0;
  const dt = kini - lalu.kini;
  if (dt <= 0) return 0;
  const dipakai = Math.max(0, usageSec - lalu.usageSec);  // detik-CPU
  return dipakai / (dt * kuota);                          // fraksi jatah core
}

class Kapasitas extends EventEmitter {
  /**
   * @param {object}   o
   * @param {Function} o.botAktif  () => jumlah bot yang SUDAH running (bukan yang sedang start)
   * @param {number}   [o.envMaks] batas keras (MAX_RUNNING_BOTS), default Infinity
   * @param {Function} [o.sumber]  () => {rssMB, tersediaMB, loopP95Ms, loadPerCore}  (untuk tes)
   * @param {string|null} [o.fileState] path simpan state, null = jangan simpan
   */
  constructor(o) {
    super();
    this.botAktif = o.botAktif;
    this.envMaks = o.envMaks != null ? o.envMaks : (Number(process.env.MAX_RUNNING_BOTS) || Infinity);
    this.fileState = o.fileState === undefined ? CFG.fileState : o.fileState;
    this.h = monitorEventLoopDelay({ resolution: 20 });
    this.sumber = o.sumber || (() => this._sumberNyata());
    this.sedangStart = 0;
    this.perBotMB = CFG.perBotAwalMB;
    this.baselineMB = CFG.baselineAwalMB;
    this.e = { tersedia: null, p95: 0, load: 0 };
    this.hist = [];
    this.snap = null;
    this.lastEmit = 0;
    this._muatState();
  }

  _sumberNyata() {
    const p95 = this.h.percentile(95) / 1e6;   // ns -> ms (0 kalau belum ada sampel)
    this.h.reset();
    return {
      rssMB: process.memoryUsage().rss / MB,
      tersediaMB: memTersediaMB(),
      loopP95Ms: Number.isFinite(p95) ? p95 : 0,
      loadPerCore: bebanPerCore()
    };
  }

  start() {
    this.h.enable();
    this.timer = setInterval(() => this.hitung(true), CFG.intervalMs);
    this.saveTimer = setInterval(() => this._simpanState(), CFG.simpanMs);
    this.timer.unref(); this.saveTimer.unref();
    this.hitung(true);
    return this;
  }
  stop() { clearInterval(this.timer); clearInterval(this.saveTimer); this.h.disable(); this._simpanState(); }

  /** sampel=true: baca sensor + update EWMA. sampel=false: hitung ulang cepat dari data terakhir (dipanggil saat event). */
  hitung(sampel) {
    const n = this.botAktif();
    if (sampel) {
      const s = this.sumber();
      this.e.tersedia = ewma(this.e.tersedia, s.tersediaMB);
      this.e.p95 = ewma(this.e.p95, s.loopP95Ms);
      this.e.load = ewma(this.e.load, s.loadPerCore);
      // belajar biaya per bot hanya saat tidak ada bot yang sedang start (RSS lagi lonjakan)
      if (this.sedangStart === 0) {
        if (n === 0) this.baselineMB = ewma(this.baselineMB, s.rssMB);
        else if (n >= 3) {
          const obs = (s.rssMB - this.baselineMB) / n;
          this.perBotMB = jepit(ewma(this.perBotMB, obs), CFG.perBotMinMB, CFG.perBotMaksMB);
        }
      }
    }
    if (this.e.tersedia == null) return this.snap;     // belum ada sampel sama sekali

    const slotRam = Math.floor((this.e.tersedia - CFG.cadanganMB) / this.perBotMB);

    // tekanan CPU/event loop dianggap naik linear terhadap jumlah bot
    const tekanan = Math.max(this.e.p95 / CFG.loopP95MaksMs, this.e.load / CFG.loadMaks);
    let slotCpu = Infinity;
    if (tekanan >= 1) slotCpu = 0;
    else if (n >= 5 && tekanan > 0.05) slotCpu = Math.floor(n * (1 / tekanan - 1));

    const slotEnv = this.envMaks - n;
    const kand = { ram: slotRam, cpu: slotCpu, env: slotEnv };
    const pembatas = Object.keys(kand).reduce((a, b) => (kand[b] < kand[a] ? b : a));
    const mentah = Math.max(0, kand[pembatas] - this.sedangStart);

    if (sampel) { this.hist.push(mentah); if (this.hist.length > CFG.riwayat) this.hist.shift(); }
    const slot = Math.max(0, Math.min(mentah, ...this.hist));   // turun cepat, naik pelan

    const baru = {
      slot, pembatas,
      sehat: slot === 0 ? 'penuh' : (slot < 5 ? 'waspada' : 'ok'),
      botAktif: n, sedangStart: this.sedangStart,
      perBotMB: Math.round(this.perBotMB),
      tersediaMB: Math.round(this.e.tersedia),
      cadanganMB: CFG.cadanganMB,
      loopP95Ms: Math.round(this.e.p95 * 10) / 10,
      loadPerCore: Math.round(this.e.load * 100) / 100,
      envMaks: Number.isFinite(this.envMaks) ? this.envMaks : null,
      waktu: Date.now()
    };
    const lama = this.snap;
    this.snap = baru;
    const penting = !lama || lama.slot !== baru.slot || lama.pembatas !== baru.pembatas ||
      lama.botAktif !== baru.botAktif || lama.sedangStart !== baru.sedangStart;
    if (penting || Date.now() - this.lastEmit >= CFG.heartbeatMs) { this.lastEmit = Date.now(); this.emit('update', baru); }
    return baru;
  }

  /** Dipanggil gate SEBELUM menyalakan bot. true = slot berhasil dipesan (sinkron, tidak bisa balapan). */
  pesan() {
    this.hitung(false);
    if (!this.snap || this.snap.slot < 1) return false;
    this.sedangStart++;
    this.hitung(false);
    return true;
  }
  /** Wajib dipanggil di finally setelah start selesai, sukses atau gagal. */
  selesai() { this.sedangStart = Math.max(0, this.sedangStart - 1); this.hitung(false); }
  /** Panggil saat ada bot start/stop supaya angka bereaksi langsung. */
  kejadian() { this.hitung(false); }

  _muatState() {
    if (!this.fileState) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.fileState, 'utf8'));
      if (j.perBotMB) this.perBotMB = jepit(j.perBotMB, CFG.perBotMinMB, CFG.perBotMaksMB);
      if (j.baselineMB) this.baselineMB = j.baselineMB;
    } catch { /* belum ada state */ }
  }
  _simpanState() {
    if (!this.fileState) return;
    try {
      fs.mkdirSync(path.dirname(this.fileState), { recursive: true });
      const tmp = this.fileState + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ perBotMB: this.perBotMB, baselineMB: this.baselineMB, waktu: Date.now() }));
      fs.renameSync(tmp, this.fileState);
    } catch { /* abaikan, state hanya optimasi */ }
  }
}

module.exports = Kapasitas;
module.exports.CFG = CFG;
