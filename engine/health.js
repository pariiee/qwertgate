'use strict';

/**
 * engine/health.js — kesehatan sistem + alarm WhatsApp.
 *
 * Kenapa ada: waktu notif WA gagal terkirim, satu-satunya cara tahu adalah
 * pemiliknya mengecek HP manual. Hal yang sama berlaku untuk bot yang mati dan
 * pembayaran yang gagal. Tidak ada satu pun alarm. Modul ini menutup itu.
 *
 * Dua aturan yang bikin alarm ini berguna, bukan menjengkelkan:
 *
 *   1. **Toleransi 3 kali berturut-turut.** Bot butuh ~14 detik buat connect
 *      setiap kali restart, dan proses restart sendiri tiap deploy. Tanpa
 *      toleransi, tiap deploy mengirim alarm palsu — dan alarm yang sering
 *      salah akan diabaikan, yang sama saja dengan tidak punya alarm.
 *   2. **Alarm cuma saat BERUBAH, lalu diulang tiap jam.** Sekali rusak lalu
 *      dibiarkan, pengulangan tiap menit bikin nomor tujuan diblokir.
 *
 * Alarm dikirim lewat `engine/notify.kirimKeNomor` — sengaja TIDAK lewat DB,
 * supaya kerusakan database tetap bisa dilaporkan.
 */

const { db } = require('./store');

const GAGAL_BERTURUT = 3;                      // ~3 menit sebelum alarm
const ULANG_ALARM_MS = 60 * 60 * 1000;         // kalau masih rusak, ingatkan tiap jam
const TOLERANSI_BOT = 0;                       // bot harus jalan tapi belum connected

let gagalBerturut = 0;
let terakhirAlarm = 0;
let sedangRusak = false;

/** Cek kesehatan. Tidak pernah melempar — kerusakan dilaporkan sebagai data. */
async function cek() {
  const h = { ok: true, db: false, bots_online: 0, bots_harus_jalan: 0, alasan: [] };

  try {
    await db.sistem.ping();
    h.db = true;
  } catch (e) {
    h.alasan.push('database tidak bisa dihubungi');
  }

  if (h.db) {
    try {
      const r = await db.bot.ringkasanHealth();
      h.bots_harus_jalan = Number(r.harus || 0);
      h.bots_online = Number(r.online || 0);
      const kurang = h.bots_harus_jalan - h.bots_online;
      if (kurang > TOLERANSI_BOT) {
        h.alasan.push(`${kurang} bot seharusnya jalan tapi belum terhubung`);
      }
    } catch (e) {
      h.alasan.push('daftar bot tidak bisa dibaca');
    }
  }

  h.ok = h.alasan.length === 0;
  return h;
}

/**
 * Dipanggil dari cron yang SUDAH ada (tiap menit). Mengembalikan keputusan
 * yang diambil, supaya bisa diuji tanpa mengirim WhatsApp sungguhan.
 * @returns {Promise<{aksi:'diam'|'alarm'|'pulih', hasil:object}>}
 */
async function periksaDanAlarm(kirim = null) {
  const hasil = await cek();

  if (hasil.ok) {
    const pulih = sedangRusak;
    gagalBerturut = 0;
    sedangRusak = false;
    terakhirAlarm = 0;
    return { aksi: pulih ? 'pulih' : 'diam', hasil };
  }

  gagalBerturut++;
  if (gagalBerturut < GAGAL_BERTURUT) return { aksi: 'diam', hasil };

  const sekarang = Date.now();
  const baruRusak = !sedangRusak;
  sedangRusak = true;

  // Kirim kalau ini kerusakan BARU, atau sudah lewat sejam sejak alarm terakhir.
  if (!baruRusak && sekarang - terakhirAlarm < ULANG_ALARM_MS) {
    return { aksi: 'diam', hasil };
  }
  terakhirAlarm = sekarang;

  const nomor = String(process.env.DEVELOPER_NUMBER || '').replace(/\D/g, '');

  const teks =
    `🚨 *Ada yang rusak di server bot*\n\n` +
    hasil.alasan.map((a) => `• ${a}`).join('\n') +
    `\n\nBot online: ${hasil.bots_online} dari ${hasil.bots_harus_jalan} yang seharusnya jalan.` +
    `\n\n_Cek: /kountole_`;

  // Jalur alarm: Telegram dulu (kalau TELEGRAM_ALERT_TOKEN & CHAT_ID diisi),
  // baru WhatsApp. Urutan ini disengaja — WA butuh satu bot admin online,
  // padahal saat semua bot mati justru itu yang tidak ada.
  if (typeof kirim === 'function') {
    try { await kirim(nomor, teks); } catch (e) { console.error('[Health] alarm gagal dikirim:', e.message); }
  } else {
    let terkirim = false;
    try {
      terkirim = await require('./notify').kirimKeTelegram(teks);
    } catch (e) {
      console.warn('[Health] alarm Telegram gagal:', e.message);
    }
    if (!terkirim && nomor) {
      try {
        terkirim = await require('./notify').kirimKeNomor(nomor, teks);
      } catch (e) {
        console.error('[Health] alarm gagal dikirim:', e.message);
      }
    }
    if (!terkirim) {
      console.warn('[Health] RUSAK tapi alarm tidak keluar (Telegram belum diisi, DEVELOPER_NUMBER kosong / tidak ada bot WA online):', hasil.alasan.join('; '));
    }
  }

  // Kabari PEMILIK tiap bot yang bermasalah — lewat bot akunnya sendiri
  // (engine/notify.kirimKeOwner), dan tautannya /dashboard, bukan /kountole:
  // halaman admin itu bukan milik user biasa.
  await kabariPemilik();

  return { aksi: 'alarm', hasil };
}


// botId -> waktu terakhir pemilik dikabari (maks 1x sejam per bot)
const sudahKabari = new Map();

async function kabariPemilik() {
  if (String(process.env.ALARM_OWNER_AKTIF || '1') === '0') return 0;
  let baris = [];
  try {
    baris = await db.bot.daftarBotBermasalah();
  } catch (e) {
    console.warn('[Health] daftar bot bermasalah tak terbaca:', e.message);
    return 0;
  }
  const sekarang = Date.now();
  let terkirim = 0;
  for (const b of baris) {
    const terakhir = sudahKabari.get(b.id) || 0;
    if (sekarang - terakhir < ULANG_ALARM_MS) continue;
    sudahKabari.set(b.id, sekarang);
    try {
      const { kirimKeOwner } = require('./notify');
      const { teksBotMati, TENGGANG_MS } = require('./watchdog');
      const okKirim = await kirimKeOwner(b.user_id, teksBotMati(TENGGANG_MS / 60000));
      if (okKirim) terkirim++;
    } catch (e) {
      console.warn(`[Health] kabar ke pemilik bot ${b.id} gagal: ${e.message}`);
    }
  }
  return terkirim;
}

/** Dipakai tes — mengembalikan penghitung ke keadaan awal. */
function reset() {
  gagalBerturut = 0;
  sudahKabari.clear();
  terakhirAlarm = 0;
  sedangRusak = false;
}

module.exports = { cek, periksaDanAlarm, reset, GAGAL_BERTURUT, ULANG_ALARM_MS };
