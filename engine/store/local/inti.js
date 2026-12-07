'use strict';

/**
 * engine/store/local/inti.js — operasi bernama untuk LocalStore (MULTI_NODE=0).
 *
 * Semua SQL engine tinggal di sini. Pemanggil tidak boleh menulis SQL lagi;
 * lihat scripts/cek-sql.js (gate) yang gagal kalau ada SQL di luar engine/store.
 *
 * Bentuk hasil harus PERSIS sama dengan kode lama supaya perilaku tidak berubah:
 *  - operasi yang dulu `const [rows] = await pool.execute(...)` mengembalikan rows
 *  - operasi yang dulu `const [res] = ...` mengembalikan res (affectedRows, dll)
 */

const { pool } = require('../../../config/database');

// ── util ──────────────────────────────────────────────────────────────────────

function kolomSet(namaTabel, fields, daftar, nilaiAwal = []) {
  const kolom = [];
  const nilai = [...nilaiAwal];
  for (const k of Object.keys(fields)) {
    if (!daftar.includes(k)) throw new Error(`kolom ${namaTabel}.${k} tidak boleh ditulis lewat store`);
    kolom.push(`\`${k}\` = ?`);
    nilai.push(fields[k]);
  }
  if (!kolom.length) return null;
  return { sql: kolom.join(', '), nilai };
}

const KOLOM_BOT = [
  'status', 'is_running', 'stop_reason', 'prefix', 'bot_number', 'main_groups',
  'qris_url', 'received_count', 'last_ad_sent_at',
];

const KOLOM_GRUP = [
  'welcome_msg', 'bye_msg', 'detect', 'autoacc', 'document', 'open_time', 'close_time',
  'limit_daily', 'welcome_on', 'bye_on', 'open_msg', 'close_msg', 'left_at',
];

// ── bots ──────────────────────────────────────────────────────────────────────

const bot = {
  /** Baris penuh. Dipakai start/restart bot & supervisor. */
  async get(id) {
    const [rows] = await pool.execute('SELECT * FROM bots WHERE id = ? LIMIT 1', [id]);
    return rows[0];
  },

  /** Kolom ringkas untuk endpoint Ruang. */
  async ringkas(id) {
    const [rows] = await pool.execute(
      'SELECT id, user_id, platform, bot_name, bot_number, prefix FROM bots WHERE id = ? LIMIT 1',
      [id]
    );
    return rows[0];
  },

  /** Kolom yang dipakai hitungan kuota. */
  async kuotaInfo(id) {
    const [rows] = await pool.execute(
      'SELECT id, user_id, receive_limit, received_count, daily_limit FROM bots WHERE id = ? LIMIT 1',
      [id]
    );
    return rows[0];
  },

  async userId(id) {
    const [rows] = await pool.execute('SELECT user_id FROM bots WHERE id = ? LIMIT 1', [id]);
    return rows[0] && rows[0].user_id;
  },

  async status(id) {
    const [rows] = await pool.execute('SELECT status FROM bots WHERE id = ? LIMIT 1', [id]);
    return rows[0];
  },

  /** Data online terakhir + kapan terakhir dikabari (dipakai engine/kabarOnline). */
  async ringkasKabar(id) {
    const [rows] = await pool.execute(
      'SELECT last_online_at, last_online_notif_at FROM bots WHERE id = ? LIMIT 1',
      [id]
    );
    return rows[0];
  },

  /**
   * Catat bot baru saja terhubung. `kabar` true = tandai sudah dikirimi kabar,
   * supaya reconnect/restart berikutnya tidak mengirim ulang.
   */
  async catatOnline(id, kabar) {
    const sql = kabar
      ? 'UPDATE bots SET last_online_at = NOW(), last_online_notif_at = NOW() WHERE id = ?'
      : 'UPDATE bots SET last_online_at = NOW() WHERE id = ?';
    await pool.execute(sql, [id]);
  },

  /** Baris { id, user_id, owner_number } untuk notifikasi owner. */
  async ownerInfo(id) {
    const [rows] = await pool.execute('SELECT id, user_id, owner_number FROM bots WHERE id = ?', [id]);
    return rows[0];
  },

  /** Bot milik satu user yang punya owner_number (tujuan notifikasi). */
  async daftarOwnerNotif(userId) {
    const [rows] = await pool.execute(
      `SELECT id, owner_number FROM bots
        WHERE user_id = ? AND owner_number IS NOT NULL AND owner_number <> ''
        ORDER BY id`,
      [userId]
    );
    return rows;
  },

  /**
   * Ubah status bot. `opsi.isRunning` (1/0) ikut ditulis kalau diisi,
   * `opsi.hapusStopReason` mengosongkan stop_reason.
   */
  async setStatus(id, status, opsi = {}) {
    const fields = { status };
    if (opsi.isRunning !== undefined) fields.is_running = opsi.isRunning;
    if (opsi.hapusStopReason) fields.stop_reason = null;
    const s = kolomSet('bots', fields, KOLOM_BOT);
    await pool.execute(`UPDATE bots SET ${s.sql} WHERE id = ?`, [...s.nilai, id]);
  },

  async setRunning(id, nilai) {
    await pool.execute('UPDATE bots SET is_running = ? WHERE id = ?', [nilai === undefined ? 1 : nilai, id]);
  },

  /** Semua bot (kolom ringan) — dipakai untuk daftar & uji. */
  async list() {
    const [rows] = await pool.execute(
      'SELECT id, platform, bot_name, bot_number, status, is_running FROM bots ORDER BY id ASC'
    );
    return rows;
  },

  /** Baris bot tanpa kredensial — dipakai fitur backup. */
  async untukBackup(id) {
    const [rows] = await pool.execute(
      `SELECT id, platform, bot_name, bot_number, owner_number, owner_name, prefix,
              footer_text, description, channel_id, qris_url, banner_url, main_groups,
              daily_limit, receive_limit, received_count, created_at, updated_at
         FROM bots WHERE id = ? LIMIT 1`,
      [id]
    );
    return rows[0];
  },

  async setPrefix(id, prefix) {
    await pool.execute('UPDATE bots SET prefix = ? WHERE id = ?', [prefix, id]);
  },

  async setMainGroups(id, jg) {
    await pool.execute('UPDATE bots SET main_groups = ? WHERE id = ?', [jg, id]);
  },

  async setBotNumber(id, nomor) {
    await pool.execute('UPDATE bots SET bot_number = ? WHERE id = ?', [nomor, id]);
  },

  async setQris(id, url) {
    await pool.execute('UPDATE bots SET qris_url = ? WHERE id = ?', [url, id]);
  },

  async setIklanTerakhir(id) {
    await pool.execute('UPDATE bots SET last_ad_sent_at = NOW() WHERE id = ?', [id]);
  },

  /**
   * Satu UPDATE atomik penambah received_count dengan batas kuota.
   * affectedRows 0 = kuota habis.
   */
  async tambahReceived(id, batas) {
    const [res] = await pool.execute(
      'UPDATE bots SET received_count = received_count + 1 WHERE id = ? AND received_count < ?',
      [id, batas]
    );
    return res;
  },

  /** Bot yang paketnya lewat > 1 jam (dipakai gatePaket.botKedaluwarsa). */
  async daftarKedaluwarsa(peranAdmin, peranSubadmin) {
    const [rows] = await pool.execute(
      `SELECT b.id, b.platform, b.user_id, b.bot_name, u.username, u.plan, u.plan_expired_at
         FROM bots b JOIN users u ON u.id = b.user_id
        WHERE b.is_running = 1
          AND u.role NOT IN (?, ?)
          AND u.plan_expired_at IS NOT NULL
          AND u.plan_expired_at < DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
      [peranAdmin, peranSubadmin]
    );
    return rows;
  },

  /** Bot yang perlu diperiksa supervisor (bukan stop karena expired). */
  async daftarSupervisor() {
    const [rows] = await pool.execute(
      "SELECT * FROM bots WHERE (stop_reason IS NULL OR stop_reason <> 'expired')"
    );
    return rows;
  },

  /** Bot trial yang siap dikirimi iklan (trialAd). */
  async daftarIklanTrial(jam) {
    const [rows] = await pool.execute(
      `SELECT b.id, b.bot_name, b.platform, b.main_groups
         FROM bots b
         JOIN users u ON u.id = b.user_id
        WHERE u.plan = 'trial'
          AND b.is_running = 1
          AND b.status = 'connected'
          AND (b.last_ad_sent_at IS NULL OR b.last_ad_sent_at <= DATE_SUB(NOW(), INTERVAL ? HOUR))`,
      [jam]
    );
    return rows;
  },

  /** Ringkasan health: berapa bot yang seharusnya jalan vs connected. */
  async ringkasanHealth() {
    const [rows] = await pool.execute(
      "SELECT SUM(is_running = 1) AS harus, SUM(status = 'connected') AS online FROM bots"
    );
    return rows[0] || {};
  },

  /** Bot yang seharusnya jalan tapi belum connected — dipakai alarm per pemilik. */
  async daftarBotBermasalah() {
    const [rows] = await pool.execute(
      `SELECT id, user_id, bot_name FROM bots
        WHERE is_running = 1 AND status <> 'connected'`
    );
    return rows;
  },

  /**
   * Bot yang boleh jadi PENGIRIM alarm sistem: milik akun admin/subadmin
   * (role `kawula` = admin, `kontul` = subadmin). Dipakai engine/notify.js —
   * alarm tidak boleh keluar lewat bot milik user biasa.
   */
  async daftarBotAdmin() {
    const [rows] = await pool.execute(
      `SELECT b.id FROM bots b JOIN users u ON u.id = b.user_id
        WHERE u.role IN ('kawula', 'kontul') AND b.is_running = 1`
    );
    return rows.map((r) => r.id);
  },
};

// ── users ─────────────────────────────────────────────────────────────────────

const user = {
  /** Paket pemilik bot (gatePaket/kuota). */
  async paketPemilik(botId) {
    const [rows] = await pool.execute(
      `SELECT u.id, u.role, u.plan, u.plan_expired_at
         FROM bots b JOIN users u ON u.id = b.user_id
        WHERE b.id = ? LIMIT 1`,
      [botId]
    );
    return rows[0];
  },

  async get(id) {
    const [rows] = await pool.execute(
      'SELECT id, role, plan, plan_expired_at FROM users WHERE id = ? LIMIT 1',
      [id]
    );
    return rows[0];
  },

  /** Username + nomor HP pemilik — dipakai teks kabar bot online. */
  async identitas(id) {
    const [rows] = await pool.execute('SELECT username, phone FROM users WHERE id = ? LIMIT 1', [id]);
    return rows[0] || null;
  },

  async phone(id) {
    const [rows] = await pool.execute('SELECT phone FROM users WHERE id = ? LIMIT 1', [id]);
    return rows[0] && rows[0].phone;
  },

  async email(id) {
    const [rows] = await pool.execute('SELECT email FROM users WHERE id = ? LIMIT 1', [id]);
    return rows[0] && rows[0].email;
  },
};

// ── kuota tambahan ────────────────────────────────────────────────────────────

const kuota = {
  async tambahan(botId) {
    const [rows] = await pool.execute(
      'SELECT jumlah FROM kuota_tambahan WHERE bot_id = ? LIMIT 1',
      [botId]
    );
    return Math.max(0, Number(rows[0] && rows[0].jumlah) || 0);
  },
};

// ── stats ─────────────────────────────────────────────────────────────────────

const stats = {
  async tambah(key, delta = 1) {
    await pool.execute(
      `INSERT INTO stats (stat_key, stat_value) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE stat_value = stat_value + ?`,
      [key, delta, delta]
    );
  },
};

// ── bot_logs ──────────────────────────────────────────────────────────────────

const logs = {
  async tambah(botId, level, message) {
    await pool.execute(
      'INSERT INTO bot_logs (bot_id, level, message) VALUES (?, ?, ?)',
      [botId, level, message]
    );
  },
};

// ── group_settings ────────────────────────────────────────────────────────────

const groupSettings = {
  /**
   * Setting aktif satu grup. Baris yang sudah ditandai keluar (`left_at`)
   * tidak ikut — kecuali pemanggil eksplisit minta ({ termasukKeluar: true })
   * mis. pembersihan/purge di panel.
   */
  async get(botId, jid, opsi = {}) {
    const syarat = opsi.termasukKeluar ? '' : ' AND left_at IS NULL';
    const [rows] = await pool.execute(
      `SELECT * FROM group_settings WHERE bot_id = ? AND group_jid = ?${syarat} LIMIT 1`,
      [botId, jid]
    );
    return rows[0];
  },

  /** Pastikan baris ada (INSERT IGNORE), dipakai sebelum update kolom. */
  async pastikan(botId, jid) {
    await pool.execute(
      `INSERT INTO group_settings (bot_id, group_jid) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE left_at = NULL`,
      [botId, jid]
    );
  },

  /** Update kolom apa pun yang ada di whitelist. `fields` = objek kolom→nilai. */
  async set(botId, jid, fields) {
    const s = kolomSet('group_settings', fields, KOLOM_GRUP);
    if (!s) return;
    const reset = Object.prototype.hasOwnProperty.call(fields, 'left_at') ? '' : ', left_at = NULL';
    await pool.execute(
      `UPDATE group_settings SET ${s.sql}${reset} WHERE bot_id = ? AND group_jid = ?`,
      [...s.nilai, botId, jid]
    );
  },

  /** Simpan/nyalakan pesan welcome atau bye sekaligus. */
  async setPesan(botId, jid, jenis, teks) {
    const kolM = jenis === 'bye' ? 'bye_msg' : 'welcome_msg';
    const kolOn = jenis === 'bye' ? 'bye_on' : 'welcome_on';
    if (!KOLOM_GRUP.includes(kolM) || !KOLOM_GRUP.includes(kolOn)) {
      throw new Error(`jenis pesan ${jenis} tidak dikenal`);
    }
    await pool.execute(
      `INSERT INTO group_settings (bot_id, group_jid, ${kolM}, ${kolOn})
       VALUES (?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE ${kolM} = VALUES(${kolM}), ${kolOn} = 1, left_at = NULL`,
      [botId, jid, teks]
    );
  },

  /** Hapus pesan welcome/bye dan matikan sakelarnya. */
  async hapusPesan(botId, jid, jenis) {
    const kolM = jenis === 'bye' ? 'bye_msg' : 'welcome_msg';
    const kolOn = jenis === 'bye' ? 'bye_on' : 'welcome_on';
    await pool.execute(
      `UPDATE group_settings SET ${kolM} = NULL, ${kolOn} = 0 WHERE bot_id = ? AND group_jid = ?`,
      [botId, jid]
    );
  },

  /** Simpan jam buka/tutup grup (kolom jam & teks dipilih pemanggil dari whitelist). */
  async setJam(botId, jid, kolomJam, kolomTeks, jam, teks) {
    if (!KOLOM_GRUP.includes(kolomJam) || !KOLOM_GRUP.includes(kolomTeks)) {
      throw new Error('kolom jam grup tidak dikenal');
    }
    await pool.execute(
      `INSERT INTO group_settings (bot_id, group_jid, ${kolomJam}, ${kolomTeks})
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE ${kolomJam} = COALESCE(VALUES(${kolomJam}), ${kolomJam}),
                               ${kolomTeks} = VALUES(${kolomTeks}),
                               left_at = NULL`,
      [botId, jid, jam, teks || null]
    );
  },

  /** Semua group_jid yang punya setting di bot ini. */
  async semuaId(botId) {
    const [rows] = await pool.execute(
      'SELECT DISTINCT group_jid FROM group_settings WHERE bot_id = ?',
      [botId]
    );
    return rows;
  },

  /**
   * Tandai baris yang tidak ada lagi di daftar grup platform (soft delete).
   * Baris lama tidak dihapus supaya setting tidak hilang saat grup sempat
   * tidak terbaca; purge > 7 hari dilakukan di sini juga.
   */
  async tandaiKeluarKecuali(botId, daftarJid) {
    const jid = daftarJid.map(String);
    if (!jid.length) return;
    const ph = jid.map(() => '?').join(',');
    await pool.execute(
      `UPDATE group_settings SET left_at = NOW()
        WHERE bot_id = ? AND group_jid NOT IN (${ph}) AND left_at IS NULL`,
      [botId, ...jid]
    );
  },

  /** Bot keluar / setting grup dihapus untuk seluruh bot. */
  async tandaiKeluarSemua(botId) {
    await pool.execute(
      'UPDATE group_settings SET left_at = NOW() WHERE bot_id = ? AND left_at IS NULL',
      [botId]
    );
  },

  async tandaiKeluar(botId, jid) {
    await pool.execute(
      'UPDATE group_settings SET left_at = NOW() WHERE bot_id = ? AND group_jid = ? AND left_at IS NULL',
      [botId, jid]
    );
  },

  /** Buang permanen baris yang sudah ditandai keluar lebih dari 7 hari. */
  async bersihkanKeluar() {
    await pool.execute(
      'DELETE FROM group_settings WHERE left_at IS NOT NULL AND left_at < DATE_SUB(NOW(), INTERVAL 7 DAY)'
    );
  },
};

// ── group_ban ─────────────────────────────────────────────────────────────────

const groupBan = {
  /** Ban satu member di grup (INSERT IGNORE — aman diulang). */
  async tambah(botId, groupJid, jid) {
    await pool.execute(
      'INSERT IGNORE INTO group_ban (bot_id, group_jid, jid) VALUES (?, ?, ?)',
      [botId, groupJid, jid]
    );
  },

  /** Hapus ban satu member di grup. */
  async hapusSatu(botId, groupJid, jid) {
    await pool.execute(
      'DELETE FROM group_ban WHERE bot_id = ? AND group_jid = ? AND jid = ?',
      [botId, groupJid, jid]
    );
  },

  async hapus(botId, jid) {
    await pool.execute('DELETE FROM group_ban WHERE bot_id = ? AND group_jid = ?', [botId, jid]);
  },
};

// ── telegram_join_requests ────────────────────────────────────────────────────

const joinRequests = {
  async simpan(botId, chatId, data) {
    await pool.execute(
      `INSERT INTO telegram_join_requests (bot_id, chat_id, user_id, username, nama, waktu)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE username=VALUES(username), nama=VALUES(nama), waktu=VALUES(waktu)`,
      [botId, String(chatId), data.jid, data.username, data.nama, data.waktu]
    );
  },

  async daftarChat(botId, chatId) {
    const [rows] = await pool.execute(
      `SELECT user_id, username, nama, waktu FROM telegram_join_requests
        WHERE bot_id=? AND chat_id=? ORDER BY waktu DESC`,
      [botId, String(chatId)]
    );
    return rows;
  },

  async hapus(botId, chatId, userId) {
    await pool.execute(
      'DELETE FROM telegram_join_requests WHERE bot_id=? AND chat_id=? AND user_id=?',
      [botId, String(chatId), String(userId)]
    );
  },

  async semua() {
    const [rows] = await pool.execute(
      'SELECT bot_id, chat_id, user_id, username, nama, waktu FROM telegram_join_requests'
    );
    return rows;
  },
};

// ── bot_sewa ──────────────────────────────────────────────────────────────────

const sewa = {
  async get(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT * FROM bot_sewa WHERE bot_id = ? AND group_jid = ? LIMIT 1',
      [botId, jid]
    );
    return rows[0];
  },

  async daftar(botId) {
    const [rows] = await pool.execute(
      'SELECT group_jid, group_name, expired_at, pending_ms FROM bot_sewa WHERE bot_id = ? ORDER BY expired_at IS NULL DESC, expired_at ASC',
      [botId]
    );
    return rows;
  },

  /** JID + expired_at semua sewa (peta cepat untuk `.listgroup`). */
  async ringkas(botId) {
    const [rows] = await pool.execute(
      'SELECT group_jid, expired_at FROM bot_sewa WHERE bot_id = ?',
      [botId]
    );
    return rows;
  },

  /** Hanya baris yang punya expired_at (dipakai daemon sewa). */
  async berjalan(botId) {
    const [rows] = await pool.execute(
      'SELECT group_jid, group_name, expired_at, warned FROM bot_sewa WHERE bot_id = ? AND expired_at IS NOT NULL',
      [botId]
    );
    return rows;
  },

  async semuaId(botId) {
    const [rows] = await pool.execute(
      'SELECT DISTINCT group_jid FROM bot_sewa WHERE bot_id = ?',
      [botId]
    );
    return rows;
  },

  /** Baris pending (expired_at NULL, pending_ms terisi). */
  async pending(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT id, pending_ms FROM bot_sewa WHERE bot_id = ? AND group_jid = ? AND expired_at IS NULL AND pending_ms IS NOT NULL LIMIT 1',
      [botId, jid]
    );
    return rows[0];
  },

  /** Apakah grup ini punya sewa yang masih aktif. */
  async aktif(botId, jid) {
    const [rows] = await pool.execute(
      'SELECT id FROM bot_sewa WHERE bot_id = ? AND group_jid = ? AND expired_at > (UNIX_TIMESTAMP() * 1000) LIMIT 1',
      [botId, jid]
    );
    return rows.length > 0;
  },

  /** Aktivasi pending saat bot masuk grup: isi expired_at, kosongkan pending_ms. */
  async aktifkanPending(id, nama, expiredAt) {
    await pool.execute(
      'UPDATE bot_sewa SET expired_at = ?, pending_ms = NULL, group_name = COALESCE(NULLIF(group_name, ?), group_name) WHERE id = ?',
      [expiredAt, nama, id]
    );
  },

  async setNama(id, nama) {
    await pool.execute('UPDATE bot_sewa SET group_name = ? WHERE id = ?', [nama, id]);
  },

  async simpanPending(botId, jid, nama, ms) {
    await pool.execute(
      `INSERT INTO bot_sewa (bot_id, group_jid, group_name, expired_at, pending_ms, warned)
       VALUES (?, ?, ?, NULL, ?, 0)
       ON DUPLICATE KEY UPDATE
         pending_ms = ?,
         expired_at = NULL,
         warned = 0`,
      [botId, jid, nama, ms, ms]
    );
  },

  /** Tambah masa sewa (kalau masih aktif: tambahkan; kalau lewat: mulai dari sekarang). */
  async aktivasi(botId, jid, nama, ms) {
    const expiredAt = Date.now() + ms;
    await pool.execute(
      `INSERT INTO bot_sewa (bot_id, group_jid, group_name, expired_at, warned)
       VALUES (?, ?, ?, ?, 0)
       ON DUPLICATE KEY UPDATE
         expired_at = IF(expired_at > UNIX_TIMESTAMP()*1000, expired_at + ?, ?),
         group_name = VALUES(group_name),
         warned = 0`,
      [botId, jid, nama, expiredAt, ms, expiredAt]
    );
    return expiredAt;
  },

  /** Perpanjang sewa ke waktu pasti tertentu (UPDATE saja, tanpa membuat baris). */
  async perpanjangHingga(botId, jid, expiredAt) {
    await pool.execute(
      'UPDATE bot_sewa SET expired_at = ?, warned = 0 WHERE bot_id = ? AND group_jid = ?',
      [expiredAt, botId, jid]
    );
  },

  /** Set expired_at ke nilai pasti (reset sewa). */
  async setExpired(botId, jid, nama, expiredAt) {
    await pool.execute(
      `INSERT INTO bot_sewa (bot_id, group_jid, group_name, expired_at, warned)
       VALUES (?, ?, ?, ?, 0)
       ON DUPLICATE KEY UPDATE expired_at = ?, group_name = ?, warned = 0`,
      [botId, jid, nama, expiredAt, expiredAt, nama]
    );
  },

  async setWarned(botId, jid) {
    await pool.execute('UPDATE bot_sewa SET warned = 1 WHERE bot_id = ? AND group_jid = ?', [botId, jid]);
  },

  async hapus(botId, jid) {
    const [res] = await pool.execute(
      'DELETE FROM bot_sewa WHERE bot_id = ? AND group_jid = ?',
      [botId, jid]
    );
    return res;
  },
};

// ── health / misc ─────────────────────────────────────────────────────────────

const TABEL_DUMP = [
  'users', 'bot_sewa', 'bot_logs', 'stats', 'rpg_members', 'rpg_transfers',
  'group_settings', 'group_ban', 'warn_records', 'blacklist', 'auto_respon',
  'gudang_list', 'telegram_join_requests',
];

const sistem = {
  async ping() {
    const [rows] = await pool.execute('SELECT 1');
    return rows;
  },

  /**
   * Dump seluruh baris satu bot dari daftar tabel yang diizinkan (fitur backup).
   * Nama tabel divalidasi terhadap daftar tetap — node tidak pernah mengirim SQL.
   */
  async dumpBot(botId, daftarTabel, batas) {
    const data = {};
    const jumlah = {};
    for (const tabel of daftarTabel) {
      if (!TABEL_DUMP.includes(tabel)) throw new Error(`tabel ${tabel} tidak boleh didump`);
      try {
        const [rows] = await pool.execute(
          `SELECT * FROM \`${tabel}\` WHERE bot_id = ? LIMIT ${Number(batas) + 1}`,
          [botId]
        );
        data[tabel] = rows.length > batas ? rows.slice(0, batas) : rows;
        jumlah[tabel] = rows.length > batas ? batas : rows.length;
      } catch (e) {
        data[tabel] = [];
        jumlah[tabel] = `dilewati: ${e.code || e.message}`;
      }
    }
    return { data, jumlah };
  },
};

module.exports = { bot, user, kuota, stats, logs, groupSettings, groupBan, joinRequests, sewa, sistem };
