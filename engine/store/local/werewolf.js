'use strict';

/**
 * engine/store/local/werewolf.js — operasi bernama untuk tabel Werewolf.
 *
 * Kenapa disimpan di DB, bukan memori: proses bot ini sudah restart 180+ kali.
 * Game yang jalan di memori hilang di tengah malam dan pemain kehilangan
 * perannya. Semua status fase + deadline disimpan supaya proses baru bisa
 * melanjutkan fase yang tertinggal (lihat engine/werewolf.js `prosesTempo`).
 */

const { pool } = require('../../../config/database');

const KOLOM_GAME = new Set(['status', 'hari', 'deadline', 'poll_msg_id', 'host_jid', 'pemenang']);
const KOLOM_PEMAIN = new Set(['nama', 'pn', 'peran', 'hidup', 'cara_mati', 'nomor']);
const STATUS_AKTIF = ['lobby', 'malam', 'siang'];

function potonganSet(fields, izin) {
  const set = [];
  const nilai = [];
  for (const [k, v] of Object.entries(fields || {})) {
    if (!izin.has(k)) throw new Error(`werewolf.${k} tidak boleh ditulis lewat store`);
    set.push(`\`${k}\` = ?`);
    nilai.push(v);
  }
  if (!set.length) throw new Error('werewolf: tidak ada kolom untuk diubah');
  return { sql: set.join(', '), nilai };
}

const game = {
  /** Game yang belum selesai di satu grup. Null kalau tidak ada. */
  async aktif(botId, groupJid) {
    const [rows] = await pool.execute(
      `SELECT * FROM ww_games
        WHERE bot_id = ? AND group_jid = ? AND status IN ('lobby','malam','siang')
        ORDER BY id DESC LIMIT 1`,
      [botId, groupJid]
    );
    return rows[0] || null;
  },

  async buat(botId, groupJid, hostJid) {
    const [hasil] = await pool.execute(
      `INSERT INTO ww_games (bot_id, group_jid, status, host_jid) VALUES (?, ?, 'lobby', ?)`,
      [botId, groupJid, hostJid]
    );
    return hasil.insertId;
  },

  async satu(id) {
    const [rows] = await pool.execute(`SELECT * FROM ww_games WHERE id = ? LIMIT 1`, [id]);
    return rows[0] || null;
  },

  async ubah(id, fields) {
    const { sql, nilai } = potonganSet(fields, KOLOM_GAME);
    await pool.execute(`UPDATE ww_games SET ${sql} WHERE id = ?`, [...nilai, id]);
  },

  /** Tutup game. `pemenang` null = dibatalkan, bukan dimenangkan siapa pun. */
  async tutup(id, pemenang) {
    await pool.execute(
      `UPDATE ww_games SET status = 'selesai', pemenang = ?, deadline = NULL, poll_msg_id = NULL WHERE id = ?`,
      [pemenang, id]
    );
  },

  /** Game satu bot yang deadline-nya lewat — dikerjakan timer pengawas. */
  async tempo(botId, batas) {
    const [rows] = await pool.execute(
      `SELECT * FROM ww_games
        WHERE bot_id = ? AND status IN ('lobby','malam','siang') AND deadline IS NOT NULL AND deadline <= ?
        ORDER BY id ASC LIMIT 20`,
      [botId, batas]
    );
    return rows;
  },

  async semuaAktif() {
    const [rows] = await pool.execute(
      `SELECT * FROM ww_games WHERE status IN ('lobby','malam','siang') ORDER BY id ASC`
    );
    return rows;
  },
};

const pemain = {
  async daftar(gameId) {
    const [rows] = await pool.execute(
      `SELECT * FROM ww_players WHERE game_id = ? ORDER BY nomor ASC, joined_at ASC`,
      [gameId]
    );
    return rows;
  },

  async satu(gameId, jid) {
    const [rows] = await pool.execute(
      `SELECT * FROM ww_players WHERE game_id = ? AND jid = ? LIMIT 1`,
      [gameId, jid]
    );
    return rows[0] || null;
  },

  /** Dipakai DM: dari jid mana pun (LID/PN) cari baris pemainnya. */
  async cariDiGame(gameId, daftarJid) {
    if (!daftarJid?.length) return null;
    const tanda = daftarJid.map(() => '?').join(',');
    const [rows] = await pool.execute(
      `SELECT * FROM ww_players WHERE game_id = ? AND (jid IN (${tanda}) OR pn IN (${tanda})) LIMIT 1`,
      [gameId, ...daftarJid, ...daftarJid]
    );
    return rows[0] || null;
  },

  async tambah(gameId, jid, nama, pn, nomor) {
    await pool.execute(
      `INSERT INTO ww_players (game_id, jid, nama, pn, nomor) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE nama = VALUES(nama), pn = VALUES(pn), nomor = VALUES(nomor)`,
      [gameId, jid, nama, pn || null, nomor || 0]
    );
  },

  async hapus(gameId, jid) {
    await pool.execute(`DELETE FROM ww_players WHERE game_id = ? AND jid = ?`, [gameId, jid]);
  },

  async ubah(gameId, jid, fields) {
    const { sql, nilai } = potonganSet(fields, KOLOM_PEMAIN);
    await pool.execute(`UPDATE ww_players SET ${sql} WHERE game_id = ? AND jid = ?`, [...nilai, gameId, jid]);
  },

  async jumlah(gameId) {
    const [rows] = await pool.execute(`SELECT COUNT(*) AS n FROM ww_players WHERE game_id = ?`, [gameId]);
    return Number(rows[0]?.n || 0);
  },
};

const aksi = {
  /** Satu pelaku = satu suara per fase; suara baru menimpa yang lama. */
  async simpan(gameId, hari, fase, pelaku, target) {
    await pool.execute(
      `INSERT INTO ww_aksi (game_id, hari, fase, pelaku, target) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE target = VALUES(target), created_at = CURRENT_TIMESTAMP`,
      [gameId, hari, fase, pelaku, target]
    );
  },

  async daftar(gameId, hari, fase) {
    const [rows] = await pool.execute(
      `SELECT pelaku, target FROM ww_aksi WHERE game_id = ? AND hari = ? AND fase = ?`,
      [gameId, hari, fase]
    );
    return rows;
  },

  async hapusGame(gameId) {
    await pool.execute(`DELETE FROM ww_aksi WHERE game_id = ?`, [gameId]);
  },
};

module.exports = {
  game,
  pemain,
  aksi,
  // dipakai tes
  _STATUS_AKTIF: STATUS_AKTIF,
};
