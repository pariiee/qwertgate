'use strict';

/**
 * plugins/11-backup.js — `.backup`: cadangkan data SATU bot ke satu file JSON,
 * kirim ke owner lewat WhatsApp, lalu file-nya DIBUANG dari server.
 *
 * Kenapa ada: tidak ada backup sama sekali di box (crontab kosong, nol file
 * .sql). Isinya akun, order, dan data RPG puluhan member. `mysqldump` seluruh
 * DB bukan pilihan di sini — yang diminta owner adalah cadangan MILIKNYA
 * SENDIRI, dikirim sebagai file, lalu server tidak menyimpan apa pun.
 *
 * ATURAN PALING PENTING DI FILE INI: **setiap query WAJIB punya `WHERE bot_id = ?`.**
 * Semua tabel di bawah ini menyimpan baris SEMUA bot dalam satu tabel
 * (diverifikasi: `rpg_members` punya kolom `bot_id` dan di dev berisi 57 baris).
 * Satu query yang lupa filternya = pelanggan A menerima daftar member pelanggan
 * B. Itu kebocoran data, bukan bug tampilan, dan tidak bisa ditarik balik.
 *
 * Command ini OWNER-ONLY (`isOwner`) — tanpa gate itu, siapa pun di grup bisa
 * mengetik `.backup` dan mengunduh data member.
 */

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { db }   = require('../../engine/store');
const { rapikanError } = require('../../engine/pesanError');

// Tabel yang isinya MILIK SATU BOT, semua dengan kolom `bot_id`.
// Daftar ini sengaja eksplisit, bukan hasil scan `information_schema`: scan
// otomatis akan ikut menyalin tabel global (`users`, `orders`, `settings`) —
// dan `users` berisi HASH PASSWORD semua orang. Lebih baik daftarnya ketinggalan
// satu tabel daripada satu hari menyalin akun orang lain.
const TABEL_BOT = [
  'group_settings',   // welcome/bye/detect/autoacc per grup
  'auto_respon',      // kata kunci auto-balas
  'blacklist',        // user yang diblokir
  'warn_records',     // catatan peringatan
  'group_ban',        // grup yang dilarang
  'gudang_list',      // gudang/daftar inventori
  'bot_sewa',         // grup sewaan
  'rpg_members',      // data RPG: uang, level, inventori member
];
const MAX_BARIS = 50000;   // ponytail: penjaga ukuran; paginasi kalau sampai kelewat

// Bot punya DB SQLite sesi WhatsApp sendiri (session.db). File ini BUKAN data
// user, dan TIDAK ikut dicadangkan: menyalinnya saat bot sedang jalan bisa
// merusak sesi yang sedang dipakai (file handle terbuka).
/** Kumpulkan seluruh data bot ini. Semua query difilter `bot_id`. */
async function kumpulkan(botId) {
  // Query hanya lewat store: kolom yang dipilih sudah tanpa kredensial, dan
  // nama tabel divalidasi di sisi store (node tidak pernah mengirim SQL).
  const bot = await db.bot.untukBackup(botId);
  if (!bot) throw new Error('Bot tidak ditemukan');

  const { data, jumlah } = await db.sistem.dumpBot(botId, TABEL_BOT, MAX_BARIS);

  return {
    berkas: {
      dibuat: new Date().toISOString(),
      format: 1,
      keterangan: 'Cadangan data bot dari qwertygate. Data ini milik satu bot saja.',
    },
    bot,
    data,
    jumlah_baris: jumlah,
  };
}

module.exports = async function backupHandler(ctx) {
  if (!ctx.isCmd) return false;
  const { command, reply, react, client, jid, botData } = ctx;
  if (command !== 'backup') return false;

  // ── Gerbang owner: WAJIB, dan WAJIB paling awal ────────────────────────────
  // Pakai `ctx.isOwner` — nilai yang SUDAH dihitung engine (satu sumber, sama
  // dengan yang dipakai 10-crm.js dan role `.menu`). Sudah menangani LID:
  // sender `...@lid` di chat pribadi di-resolve ke nomor dulu.
  //
  // JANGAN kembali ke trik lama "panggil handler 05-owner dengan ctx tiruan lalu
  // simpulkan owner dari TIDAK ADANYA balasan". Trik itu punya lubang: 05-owner
  // membalas `return true` tanpa pesan untuk pengirim yang di-BLACKLIST, dan
  // kesimpulan "tidak ada balasan = saya owner" membuat orang yang di-ban justru
  // bisa mengunduh seluruh data member. Menyimpulkan izin dari ketiadaan sinyal
  // selalu salah — pakai sinyal positif.
  if (!ctx.isOwner) {
    await reply('⛔ Command ini khusus owner bot. Data cadangan tidak dibagikan ke orang lain.');
    return true;
  }

  const botId = botData?.id;
  if (!botId) { await reply('❌ Bot tidak dikenali.'); return true; }

  const mulai = Date.now();
  try {
    await react('⏳');
    const isi = await kumpulkan(botId);

    // File sementara di /tmp — NAMA ACAK supaya dua `.backup` bersamaan tidak
    // saling menimpa. Dibuang di `finally`, apa pun yang terjadi.
    const namaFile = `backup_${(botData.bot_name || 'bot').replace(/[^\w.-]/g, '_')}_${botId}_${Date.now()}.json`;
    const berkas = path.join(os.tmpdir(), namaFile);
    fs.writeFileSync(berkas, JSON.stringify(isi, null, 2), 'utf8');
    const ukuran = fs.statSync(berkas).size;

    try {
      await client.message.send(jid, {
        // `{ type:'document', media }` = bahasa zapo, dan zapo memang punya
        // `case 'document'` (pakai content.media + fileName). Terverifikasi.
        type: 'document',
        media: fs.readFileSync(berkas),
        mimetype: 'application/json',
        fileName: namaFile,
      });

      await reply(
        `✅ *Cadangan selesai*\n\n` +
        `Bot: *${botData.bot_name}*\n` +
        `Ukuran: ${(ukuran / 1024).toFixed(1)} KB\n` +
        `Waktu: ${Date.now() - mulai} ms\n\n` +
        Object.entries(isi.jumlah_baris)
          .map(([t, n]) => `• ${t}: ${n}`)
          .join('\n') +
        `\n\n_File hanya dikirim ke nomor ini, dan sudah dihapus dari server._`
      );
      await react('✅');
    } finally {
      // Dibuang SELALU — termasuk kalau kirimnya gagal. "Tidak menumpuk di VPS"
      // itu janji ke owner, dan janji yang cuma benar saat sukses bukan janji.
      try { fs.unlinkSync(berkas); } catch { /* sudah tidak ada */ }
    }
  } catch (e) {
    console.error('[Backup] gagal:', e.message);
    await react('❌');
    await reply(`❌ Cadangan gagal: ${rapikanError(e)}`);
  }
  return true;
};

// Owner-only: tidak masuk ALL_COMMANDS/CATS supaya tidak muncul di `.menu`.
// Konsekuensinya alias tidak ada — memang tidak diinginkan di sini.
//
// Awas: JANGAN `module.exports = fn` lalu `module.exports.limitedCmds = ...`.
// Itu MENEMPELKAN properti ke fungsi, bukan menggantinya — dan loader di
// engine/whatsappEngine.js cuma menerima `typeof mod === 'function'` atau
// `mod.handler`. Hasilnya plugin dimuat TANPA ERROR, command muncul di log,
// tapi handler-nya tidak pernah dipanggil dan bot diam saja.
module.exports.limitedCmds = new Set([]);
