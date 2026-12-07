'use strict';

/**
 * engine/store/local/undercover.js — operasi bernama untuk tabel Undercover.
 *
 * Sama seperti Werewolf: status disimpan di DB, bukan memori, supaya game
 * selamat dari restart dan fase yang deadline-nya lewat bisa dilanjutkan
 * pengawas waktu (lihat engine/undercover.js `prosesTempo`).
 */

const { pool } = require('../../../config/database');

const KOLOM_GAME = new Set([
  'status', 'babak', 'deadline', 'poll_msg_id', 'pemenang',
  'kata_sipil', 'kata_uc', 'white_aktif', 'tersangka_jid', 'antrian', 'giliran',
]);
const KOLOM_PEMAIN = new Set(['nama', 'pn', 'peran', 'hidup', 'cara_mati', 'nomor']);
const STATUS_AKTIF = ['lobby', 'bicara', 'voting', 'tebakan'];

function potonganSet(fields, izin, nama) {
  const set = [];
  const nilai = [];
  for (const [k, v] of Object.entries(fields || {})) {
    if (!izin.has(k)) throw new Error(`${nama}.${k} tidak boleh ditulis lewat store`);
    set.push(`\`${k}\` = ?`);
    nilai.push(v);
  }
  if (!set.length) throw new Error(`${nama}: tidak ada kolom untuk diubah`);
  return { sql: set.join(', '), nilai };
}

const game = {
  /** Game yang belum selesai di satu grup. Null kalau tidak ada. */
  async aktif(botId, groupJid) {
    const [rows] = await pool.execute(
      `SELECT * FROM uc_games
        WHERE bot_id = ? AND group_jid = ? AND status IN ('lobby','bicara','voting','tebakan')
        ORDER BY id DESC LIMIT 1`,
      [botId, groupJid]
    );
    return rows[0] || null;
  },

  async buat(botId, groupJid, hostJid, whiteAktif) {
    const [hasil] = await pool.execute(
      `INSERT INTO uc_games (bot_id, group_jid, status, host_jid, white_aktif)
       VALUES (?, ?, 'lobby', ?, ?)`,
      [botId, groupJid, hostJid, whiteAktif ? 1 : 0]
    );
    return hasil.insertId;
  },

  async satu(id) {
    const [rows] = await pool.execute(`SELECT * FROM uc_games WHERE id = ? LIMIT 1`, [id]);
    return rows[0] || null;
  },

  async ubah(id, fields) {
    const { sql, nilai } = potonganSet(fields, KOLOM_GAME, 'undercover');
    await pool.execute(`UPDATE uc_games SET ${sql} WHERE id = ?`, [...nilai, id]);
  },

  /** Tutup game. `pemenang` null = dibatalkan. */
  async tutup(id, pemenang) {
    await pool.execute(
      `UPDATE uc_games SET status = 'selesai', pemenang = ?, deadline = NULL, poll_msg_id = NULL,
              tersangka_jid = NULL, antrian = NULL, giliran = 0 WHERE id = ?`,
      [pemenang, id]
    );
  },

  /** Game satu bot yang deadline-nya lewat — dikerjakan timer pengawas. */
  async tempo(botId, batas) {
    const [rows] = await pool.execute(
      `SELECT * FROM uc_games
        WHERE bot_id = ? AND status IN ('lobby','bicara','voting','tebakan')
          AND deadline IS NOT NULL AND deadline <= ?
        ORDER BY id ASC LIMIT 20`,
      [botId, batas]
    );
    return rows;
  },

  async semuaAktif() {
    const [rows] = await pool.execute(
      `SELECT * FROM uc_games WHERE status IN ('lobby','bicara','voting','tebakan') ORDER BY id ASC`
    );
    return rows;
  },
};

const pemain = {
  async daftar(gameId) {
    const [rows] = await pool.execute(
      `SELECT * FROM uc_players WHERE game_id = ? ORDER BY nomor ASC, joined_at ASC`,
      [gameId]
    );
    return rows;
  },

  async satu(gameId, jid) {
    const [rows] = await pool.execute(
      `SELECT * FROM uc_players WHERE game_id = ? AND jid = ? LIMIT 1`,
      [gameId, jid]
    );
    return rows[0] || null;
  },

  /** Dipakai DM: dari jid mana pun (LID/PN) cari baris pemainnya. */
  async cariDiGame(gameId, daftarJid) {
    if (!daftarJid?.length) return null;
    const tanda = daftarJid.map(() => '?').join(',');
    const [rows] = await pool.execute(
      `SELECT * FROM uc_players WHERE game_id = ? AND (jid IN (${tanda}) OR pn IN (${tanda})) LIMIT 1`,
      [gameId, ...daftarJid, ...daftarJid]
    );
    return rows[0] || null;
  },

  async tambah(gameId, jid, nama, pn, nomor) {
    await pool.execute(
      `INSERT INTO uc_players (game_id, jid, nama, pn, nomor) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE nama = VALUES(nama), pn = VALUES(pn), nomor = VALUES(nomor)`,
      [gameId, jid, nama, pn || null, nomor || 0]
    );
  },

  async hapus(gameId, jid) {
    await pool.execute(`DELETE FROM uc_players WHERE game_id = ? AND jid = ?`, [gameId, jid]);
  },

  async ubah(gameId, jid, fields) {
    const { sql, nilai } = potonganSet(fields, KOLOM_PEMAIN, 'undercover.pemain');
    await pool.execute(`UPDATE uc_players SET ${sql} WHERE game_id = ? AND jid = ?`, [...nilai, gameId, jid]);
  },

  async jumlah(gameId) {
    const [rows] = await pool.execute(`SELECT COUNT(*) AS n FROM uc_players WHERE game_id = ?`, [gameId]);
    return Number(rows[0]?.n || 0);
  },
};

const aksi = {
  /** Satu pelaku = satu suara per babak; suara baru menimpa yang lama. */
  async simpan(gameId, babak, fase, pelaku, target) {
    await pool.execute(
      `INSERT INTO uc_aksi (game_id, babak, fase, pelaku, target) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE target = VALUES(target), created_at = CURRENT_TIMESTAMP`,
      [gameId, babak, fase, pelaku, target]
    );
  },

  async daftar(gameId, babak, fase) {
    const [rows] = await pool.execute(
      `SELECT pelaku, target FROM uc_aksi WHERE game_id = ? AND babak = ? AND fase = ?
        ORDER BY id ASC`,
      [gameId, babak, fase]
    );
    return rows;
  },

  async hapusGame(gameId) {
    await pool.execute(`DELETE FROM uc_aksi WHERE game_id = ?`, [gameId]);
  },
};

const setting = {
  /** Preferensi Mr. White per grup. Default: aktif. */
  async white(botId, groupJid) {
    const [rows] = await pool.execute(
      `SELECT white_aktif FROM uc_setting WHERE bot_id = ? AND group_jid = ? LIMIT 1`,
      [botId, groupJid]
    );
    return rows[0] ? !!(rows[0].white_aktif) : true;
  },

  async setWhite(botId, groupJid, aktif) {
    await pool.execute(
      `INSERT INTO uc_setting (bot_id, group_jid, white_aktif) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE white_aktif = VALUES(white_aktif)`,
      [botId, groupJid, aktif ? 1 : 0]
    );
  },
};

module.exports = {
  game,
  pemain,
  aksi,
  setting,
  _STATUS_AKTIF: STATUS_AKTIF,
};
