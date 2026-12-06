'use strict';

/**
 * controllers/sistemController.js — tab "Sistem" di /kountole.
 *
 * Isinya hal-hal yang sebelumnya cuma bisa dilihat lewat SSH: kesehatan bot,
 * beban server, jejak aktivitas admin, pendapatan, dan broadcast ke user.
 * Semua endpoint di sini WAJIB admin (dipasang di server.js dengan requireKing).
 *
 * Kenapa dibuat walau datanya masih kecil: halaman ini yang menjawab
 * "server gua sehat nggak?" tanpa buka terminal — dan pertanyaan itu jadi
 * makin sering, bukan makin jarang, begitu user nambah.
 */

const os = require('os');
const fs = require('fs');
const path = require('path');
const { pool } = require('../config/database');
const dbProfiler = require('../config/dbProfiler');
const storeMetrik = require('../engine/store/storeMetrik');

/**
 * GET /api/sistem/db-profil — 30 bentuk query teratas sejak proses terakhir start.
 * Read-only, tanpa query DB sendiri.
 */
function dbProfil(req, res) {
  return res.json({
    ok: true,
    uptimeMenit: +((Date.now() - dbProfiler.mulai) / 60000).toFixed(1),
    profil: dbProfiler.ringkas(30),
  });
}

/**
 * GET /api/sistem/store-profil — metrik per operasi store (butir E).
 * Read-only, tanpa query DB sendiri. Hanya hitungan waktu dari storeMetrik.
 */
function storeProfil(req, res) {
  return res.json({
    ok: true,
    uptimeMenit: +((Date.now() - storeMetrik.mulai) / 60000).toFixed(1),
    ringkas: storeMetrik.ringkas(40),
  });
}

function sendError(res, status, message) {
  return res.status(status).json({ ok: false, message });
}

// ─── Jejak aktivitas admin ───────────────────────────────────────────────────

/**
 * Catat satu aksi admin. Dipanggil dari SATU middleware di server.js yang
 * menempel ke seluruh `/api/admin/*` — bukan ditempel manual di tiap handler.
 *
 * Dua alasan dipilih middleware:
 *   1. Route admin yang ditambah nanti otomatis ikut terekam; tidak ada yang
 *      bisa lupa mencatat.
 *   2. Tidak ada handler yang bisa "menghindari" pencatatan.
 *
 * Fire-and-forget: jejak audit TIDAK BOLEH menggagalkan aksi admin. Kalau DB
 * sedang sakit, yang gagal cuma pencatatannya — dan itu pun diberitakan.
 */
function catatAudit({ userId, username, method, path: jalur, status, ip }) {
  pool.execute(
    'INSERT INTO admin_log (user_id, username, method, path, status, ip) VALUES (?, ?, ?, ?, ?, ?)',
    [
      userId ?? null,
      username ? String(username).slice(0, 64) : null,
      String(method || '').slice(0, 8),
      String(jalur || '').slice(0, 255),
      Number.isFinite(Number(status)) ? Number(status) : null,
      ip ? String(ip).slice(0, 64) : null,
    ]
  ).catch((e) => {
    // SENGAJA console.error, bukan logBot: logBot menulis ke DB, dan DB-lah
    // yang paling mungkin jadi penyebab gagalnya di titik ini.
    console.error(`[Audit] gagal catat ${method} ${jalur}: ${e.message}`);
  });
}

/** Daftar aksi admin terakhir dengan filter tanggal. */
async function audit(req, res) {
  try {
    const { date } = req.query;
    let query = `SELECT id, username, method, path, status, ip, created_at FROM admin_log`;
    const params = [];

    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      query += ` WHERE created_at >= ? AND created_at <= CONCAT(?, ' 23:59:59')`;
      params.push(date, date);
    }

    query += ` ORDER BY id DESC LIMIT 50`;

    const [rows] = await pool.execute(query, params);
    return res.json({ ok: true, logs: rows });
  } catch (e) {
    // 1146 = tabel belum ada. Deployment yang belum menjalankan sync-schema
    // bukan "error server" — beri tahu apa yang harus dijalankan.
    const belumMigrasi = e?.errno === 1146 || /doesn't exist/i.test(e?.message || '');
    console.error('[Audit] gagal baca:', e.message);
    if (belumMigrasi) {
      return res.json({
        ok: true,
        logs: [],
        catatan: 'Tabel admin_log belum dibuat. Jalankan: node scripts/sync-schema.js',
      });
    }
    return sendError(res, 500, 'Gagal membaca log aktivitas');
  }
}

// ─── Kesehatan + beban server ────────────────────────────────────────────────

/**
 * Ambil angka beban server. Modul `os` bawaan Node, BUKAN /proc — supaya
 * kodenya yang sama jalan di Windows (dev) dan Linux (produksi).
 */
function resource() {
  const totalRam = os.totalmem();
  const bebasRam = os.freemem();
  const cpu = os.cpus() || [];
  const load = typeof os.loadavg === 'function' ? os.loadavg() : [0, 0, 0];

  // Disk: filesystem yang menampung folder aplikasi ini.
  let disk = null;
  try {
    const s = fs.statfsSync(path.resolve(__dirname, '..'));
    const total = Number(s.blocks) * Number(s.bsize);
    const bebas = Number(s.bavail) * Number(s.bsize);
    disk = { total, bebas, terpakai: total - bebas };
  } catch (e) {
    console.warn('[Sistem] statfs gagal:', e.message);
  }

  return {
    ram: { total: totalRam, bebas: bebasRam, terpakai: totalRam - bebasRam },
    disk,
    cpu: {
      inti: cpu.length,
      model: cpu[0]?.model || null,
      load,
      // PENTING dan sudah terbukti di box ini: di LXC/container, loadavg bisa
      // milik HOST, bukan container. Nilainya pernah 320-426 padahal botnya
      // santai. Jangan ditampilkan sebagai "beban bot ini".
      loadCatatan: 'Di LXC/container, loadavg bisa menunjukkan beban HOST, bukan bot ini.',
    },
    uptimeProses: process.uptime(),
    uptimeSistem: os.uptime(),
    node: process.version,
    platform: `${os.platform()} ${os.release()}`,
  };
}

/** Kesehatan bot + beban server + versi aplikasi. */
async function status(req, res) {
  let kesehatan = null;
  try {
    kesehatan = await require('../engine/health').cek();
  } catch (e) {
    console.error('[Sistem] health.cek gagal:', e.message);
  }

  let versi = null;
  try {
    versi = require('../package.json').version || null;
  } catch { /* package.json tanpa version — bukan alasan gagal */ }

  // Angka kapasitas realtime: engine/kapasitasRuntime (sampling 2 detik),
  // lalu satu rumus di engine/slotInfo — sama persis dengan /api/health.
  const kap = require('../engine/kapasitasRuntime');
  const k = kap.snap || kap.hitung(false) || {};
  const info = require('../engine/slotInfo').angka(k);
  const maxBots = info.maks;
  const sisaSlotBot = info.sisa;

  return res.json({
    ok: true,
    kesehatan,
    resource: resource(),
    versi,
    kapasitas: {
      maxBots,
      sisaSlotBot,
      estimasiPerBotMb: k.perBotMB || null,
      bufferOsMb: k.cadanganMB || null,
      perBotMb: k.perBotMB || null,
      pembatas: k.pembatas || null,
      sehat: k.sehat || null,
      sesiAktif: k.botAktif || 0,
      sedangStart: k.sedangStart || 0,
      tersediaMB: k.tersediaMB || null,
      loopP95Ms: k.loopP95Ms ?? null,
      loadPerCore: k.loadPerCore ?? null,
      maxSlot: k.slot || 0,
      waktu: k.waktu || null,
    },
    waktuServer: new Date().toISOString(),
  });
}

// ─── Pendapatan ──────────────────────────────────────────────────────────────

/**
 * Pendapatan 14 hari terakhir + ringkasan seumur hidup.
 *
 * Sengaja ditulis walau `orders` masih kosong: begitu ada penjualan pertama,
 * angkanya langsung kelihatan tanpa perlu deploy lagi. Yang penting angkanya
 * NYATA — kalau nol, tampil nol.
 *
 * `DATE_FORMAT` dipakai, bukan `DATE()`: kolom DATE dikembalikan driver sebagai
 * objek Date, dan di server ber-TZ Asia/Jakarta itu bisa bergeser sehari.
 * String 'YYYY-MM-DD' bebas dari masalah itu.
 */
async function pendapatan(req, res) {
  try {
    const { from, to } = req.query;
    const isCustom = from && to;

    if (isCustom && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))) {
      return sendError(res, 400, 'Format tanggal tidak valid (gunakan YYYY-MM-DD)');
    }

    let harianQuery = `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS tgl,
              COUNT(*) AS jumlah,
              COALESCE(SUM(amount), 0) AS total
         FROM orders
        WHERE status = 'paid'`;
    let ringkasQuery = `SELECT
         COALESCE(SUM(CASE WHEN status = 'paid'    THEN amount END), 0) AS total_lunas,
         COUNT(CASE WHEN status = 'paid'    THEN 1 END)                AS jumlah_lunas,
         COUNT(CASE WHEN status = 'pending' THEN 1 END)                AS jumlah_pending
        FROM orders`;
    const harianParams = [];
    const ringkasParams = [];

    if (isCustom) {
      harianQuery += ` AND created_at >= ? AND created_at <= CONCAT(?, ' 23:59:59') GROUP BY tgl ORDER BY tgl`;
      harianParams.push(from, to);
      ringkasQuery += ` WHERE created_at >= ? AND created_at <= CONCAT(?, ' 23:59:59')`;
      ringkasParams.push(from, to);
    } else {
      harianQuery += ` AND created_at >= DATE_SUB(CURDATE(), INTERVAL 13 DAY) GROUP BY tgl ORDER BY tgl`;
    }

    const [harian] = await pool.execute(harianQuery, harianParams);
    const [ringkas] = await pool.execute(ringkasQuery, ringkasParams);

    const peta = new Map(harian.map((r) => [String(r.tgl), r]));
    const seri = [];

    if (isCustom) {
      const cur = new Date(from + 'T00:00:00Z');
      const akhir = new Date(to + 'T00:00:00Z');
      const diffDays = Math.min(90, Math.max(0, Math.round((akhir - cur) / 86400000)));
      for (let i = 0; i <= diffDays; i++) {
        const d = new Date(cur.getTime() + i * 86400000);
        const kunci = d.toISOString().slice(0, 10);
        const r = peta.get(kunci);
        seri.push({ tgl: kunci, jumlah: Number(r?.jumlah || 0), total: Number(r?.total || 0) });
      }
    } else {
      for (let i = 13; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const kunci = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const r = peta.get(kunci);
        seri.push({ tgl: kunci, jumlah: Number(r?.jumlah || 0), total: Number(r?.total || 0) });
      }
    }

    return res.json({
      ok: true,
      seri,
      ringkas: {
        total_lunas: Number(ringkas[0]?.total_lunas || 0),
        jumlah_lunas: Number(ringkas[0]?.jumlah_lunas || 0),
        jumlah_pending: Number(ringkas[0]?.jumlah_pending || 0),
      },
    });
  } catch (e) {
    console.error('[Sistem] pendapatan gagal:', e.message);
    return sendError(res, 500, 'Gagal memuat pendapatan');
  }
}

// ─── Broadcast ───────────────────────────────────────────────────────────────

/**
 * Kirim satu pesan ke SEMUA user aktif, lewat bot masing-masing.
 *
 * Batasnya nyata dan tidak disembunyikan: `kirimKeOwner` mengirim lewat bot
 * MILIK USER ITU SENDIRI. Kalau botnya sedang mati, pesannya tidak sampai —
 * dan itu dilaporkan ke admin, bukan dibiarkan tampak sukses.
 */
async function broadcast(req, res) {
  const teks = String(req.body?.teks || '').trim();
  if (!teks) return sendError(res, 400, 'Pesan tidak boleh kosong');
  if (teks.length > 2000) return sendError(res, 400, 'Pesan maksimal 2000 karakter');

  let users;
  try {
    [users] = await pool.execute(
      'SELECT id, username FROM users WHERE is_active = 1 ORDER BY id'
    );
  } catch (e) {
    console.error('[Broadcast] gagal ambil user:', e.message);
    return sendError(res, 500, 'Gagal mengambil daftar user');
  }

  const notify = require('../engine/notify');
  const gagal = [];
  let terkirim = 0;

  // berurutan, bukan paralel. Satu bot yang mengirim dan WA membatasi
  // laju — paralel di sini cuma bikin pesan ditolak. Ganti ke antrean kalau
  // jumlah user sudah ratusan.
  for (const u of users) {
    try {
      if (await notify.kirimKeOwner(u.id, teks)) terkirim++;
      else gagal.push(u.username || `user#${u.id}`);
    } catch (e) {
      console.error(`[Broadcast] gagal ke ${u.username}: ${e.message}`);
      gagal.push(u.username || `user#${u.id}`);
    }
  }

  // Laporkan APA ADANYA. "Terkirim ke semua" padahal ada yang gagal itu persis
  // jenis kebohongan yang bikin admin tidak pernah tahu ada masalah.
  return res.json({
    ok: true,
    terkirim,
    gagal: gagal.length,
    total: users.length,
    message: gagal.length
      ? `Terkirim ke ${terkirim}/${users.length} user. Tidak sampai: ${gagal.join(', ')} (bot-nya sedang mati).`
      : `Terkirim ke ${terkirim}/${users.length} user.`,
  });
}

/**
 * Catat log sistem secara menyeluruh (auth, admin, cron, bot, billing).
 */
function catatLogSistem({ category = 'system', level = 'info', actor = 'system', action, message, ip = null }) {
  pool.execute(
    'INSERT INTO system_logs (category, level, actor, action, message, ip) VALUES (?, ?, ?, ?, ?, ?)',
    [
      String(category).slice(0, 32),
      String(level).slice(0, 16),
      String(actor || 'system').slice(0, 64),
      String(action || 'UNKNOWN').slice(0, 64),
      String(message || ''),
      ip ? String(ip).slice(0, 64) : null,
    ]
  ).catch((e) => {
    console.error(`[SystemLog] gagal catat: ${e.message}`);
  });
}

/** API untuk membaca log sistem dengan filter kategori, level, dan search */
async function getSystemLogs(req, res) {
  try {
    const { category, level, q } = req.query;
    const conds = [];
    const vals = [];

    if (category) { conds.push('category = ?'); vals.push(category); }
    if (level) { conds.push('level = ?'); vals.push(level); }
    if (q) {
      conds.push('(message LIKE ? OR actor LIKE ? OR action LIKE ?)');
      const like = `%${q}%`;
      vals.push(like, like, like);
    }

    const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
    const [rows] = await pool.execute(
      `SELECT id, category, level, actor, action, message, ip, created_at
       FROM system_logs
       ${where}
       ORDER BY id DESC LIMIT 150`,
      vals
    );
    return res.json({ ok: true, logs: rows });
  } catch (e) {
    console.error('[SystemLog] gagal baca:', e.message);
    return res.json({ ok: true, logs: [] });
  }
}

async function publicHealth(req, res) {
  try {
    const resrc = resource();
    let dbOk = false;
    let counts = { wa: 0, tg: 0, dc: 0, online: 0, total: 0 };
    try {
      await pool.execute('SELECT 1');
      dbOk = true;
      const [r] = await pool.execute(`
        SELECT 
          SUM(platform = 'whatsapp' AND status = 'connected') AS wa_online,
          SUM(platform = 'telegram' AND status = 'connected') AS tg_online,
          SUM(platform = 'discord' AND status = 'connected') AS dc_online,
          SUM(status = 'connected') AS total_online,
          COUNT(*) AS total_bots
        FROM bots
      `);
      counts = {
        wa: Number(r[0]?.wa_online || 0),
        tg: Number(r[0]?.tg_online || 0),
        dc: Number(r[0]?.dc_online || 0),
        online: Number(r[0]?.total_online || 0),
        total: Number(r[0]?.total_bots || 0),
      };
    } catch {}

    // GLOBAL, bukan per akun: jumlahkan semua bot di server. Rumusnya sama
    // dengan panel admin (engine/slotInfo) — jangan bikin angka sendiri.
    const info = require('../engine/slotInfo').angka(
      require('../engine/kapasitasRuntime').snap
    );
    const cleanLogs = require('../engine/publicActivity').getActivities();

    const ramUsedMb = Math.round(resrc.ram.terpakai / (1024 * 1024));
    const ramTotalMb = Math.round(resrc.ram.total / (1024 * 1024));
    const ramPercent = Math.min(100, Math.round((ramUsedMb / ramTotalMb) * 100));

    const diskUsedGb = resrc.disk ? (resrc.disk.terpakai / (1024 ** 3)).toFixed(1) : '0';
    const diskTotalGb = resrc.disk ? (resrc.disk.total / (1024 ** 3)).toFixed(1) : '0';
    const diskPercent = resrc.disk ? Math.min(100, Math.round((resrc.disk.terpakai / resrc.disk.total) * 100)) : 0;

    const upSec = Math.floor(resrc.uptimeProses || 0);
    const upStr = `${Math.floor(upSec / 3600)}j ${Math.floor((upSec % 3600) / 60)}m ${upSec % 60}d`;

    return res.json({
      ok: true,
      timestamp: Date.now(),
      metrics: {
        ram: { percent: ramPercent, usedMb: ramUsedMb, totalMb: ramTotalMb },
        disk: { percent: diskPercent, usedGb: diskUsedGb, totalGb: diskTotalGb },
        uptime: upStr,
        bots: {
          online: counts.online,
          terpakai: info.terpakai,
          max: info.maks,
          sisa: info.sisa,
          totalRegistered: counts.total,
        }
      },
      services: {
        database: { status: dbOk ? 'healthy' : 'down' },
        whatsapp: { status: counts.wa > 0 ? 'healthy' : 'idle', online_bots: counts.wa },
        telegram: { status: counts.tg > 0 ? 'healthy' : 'idle', online_bots: counts.tg },
        discord:  { status: counts.dc > 0 ? 'healthy' : 'idle', online_bots: counts.dc }
      },
      logs: cleanLogs,
      runtime: require('../engine/botRunner').info(),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}

/**
 * GET /api/sistem/kapasitas — snapshot kapasitas terkini (admin).
 * Sinkron dan murah: cuma membaca angka terakhir, tidak menyentuh disk/DB.
 */
function kapasitasSnap(req, res) {
  const kap = require('../engine/kapasitasRuntime');
  const s = kap.snap || kap.hitung(false);
  if (!s) return sendError(res, 503, 'Kapasitas belum siap, coba lagi sebentar lagi');
  // + angka turunan (terpakai / maks / sisa) dari rumus yang sama dengan health.
  return res.json({ ...s, ...require('../engine/slotInfo').angka(s) });
}

module.exports = { status, kapasitasSnap, audit, pendapatan, broadcast, catatAudit, catatLogSistem, getSystemLogs, publicHealth, dbProfil, storeProfil };
