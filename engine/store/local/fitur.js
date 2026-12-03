'use strict';

/**
 * engine/store/local/fitur.js — operasi bernama untuk tabel fitur per-bot:
 * blacklist, warn_records, auto_respon, gudang_list.
 *
 * Semua kolom yang ditulis berasal dari daftar tetap; tidak ada nama kolom
 * yang datang dari input pengguna.
 */

const { pool } = require('../../../config/database');

const blacklist = {
  async daftarJid(botId) {
    const [rows] = await pool.execute('SELECT jid FROM blacklist WHERE bot_id = ?', [botId]);
    return rows;
  },

  async daftar(botId) {
    const [rows] = await pool.execute('SELECT jid, reason FROM blacklist WHERE bot_id = ?', [botId]);
    return rows;
  },

  /** INSERT IGNORE: target yang sudah ter-ban bukan error. */
  async tambah(botId, jid, reason) {
    await pool.execute(
      'INSERT IGNORE INTO blacklist (bot_id, jid, reason) VALUES (?, ?, ?)',
      [botId, jid, reason]
    );
  },

  async hapus(botId, jid) {
    await pool.execute('DELETE FROM blacklist WHERE bot_id = ? AND jid = ?', [botId, jid]);
  },
};

const warn = {
  async muat(botId) {
    const [rows] = await pool.execute(
      'SELECT group_jid, member_jid, warn_count, warn_limit FROM warn_records WHERE bot_id = ?',
      [botId]
    );
    return rows;
  },

  /** INSERT ... ON DUPLICATE: naikkan hitungan warn satu member. */
  async naikkan(botId, groupJid, memberJid, jumlah, batas) {
    await pool.execute(
      `INSERT INTO warn_records (bot_id, group_jid, member_jid, warn_count, warn_limit)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE warn_count = ?, updated_at = NOW()`,
      [botId, groupJid, memberJid, jumlah, batas, jumlah]
    );
  },

  async set(botId, groupJid, memberJid, jumlah) {
    await pool.execute(
      'UPDATE warn_records SET warn_count = ? WHERE bot_id = ? AND group_jid = ? AND member_jid = ?',
      [jumlah, botId, groupJid, memberJid]
    );
  },

  async setLimit(botId, groupJid, batas) {
    await pool.execute(
      'UPDATE warn_records SET warn_limit = ? WHERE bot_id = ? AND group_jid = ?',
      [batas, botId, groupJid]
    );
  },

  async hapus(botId, groupJid, memberJid) {
    await pool.execute(
      'DELETE FROM warn_records WHERE bot_id = ? AND group_jid = ? AND member_jid = ?',
      [botId, groupJid, memberJid]
    );
  },

  async hapusGrup(botId, groupJid) {
    await pool.execute(
      'DELETE FROM warn_records WHERE bot_id = ? AND group_jid = ?',
      [botId, groupJid]
    );
  },

  async daftarGrup(botId, groupJid) {
    const [rows] = await pool.execute(
      'SELECT member_jid, warn_count, warn_limit FROM warn_records WHERE bot_id = ? AND group_jid = ? AND warn_count > 0 ORDER BY warn_count DESC',
      [botId, groupJid]
    );
    return rows;
  },
};

const autoRespon = {
  async daftar(botId) {
    const [rows] = await pool.execute(
      'SELECT trigger_key, response FROM auto_respon WHERE bot_id = ? ORDER BY trigger_key ASC',
      [botId]
    );
    return rows;
  },

  async tambah(botId, trigger, response) {
    await pool.execute(
      'INSERT INTO auto_respon (bot_id, trigger_key, response) VALUES (?, ?, ?)',
      [botId, trigger, response]
    );
  },

  async ubah(botId, trigger, response) {
    const [res] = await pool.execute(
      'UPDATE auto_respon SET response = ? WHERE bot_id = ? AND trigger_key = ?',
      [response, botId, trigger]
    );
    return res;
  },

  async hapus(botId, trigger) {
    const [res] = await pool.execute(
      'DELETE FROM auto_respon WHERE bot_id = ? AND trigger_key = ?',
      [botId, trigger]
    );
    return res;
  },
};

const gudang = {
  async tambah(botId, key, description) {
    await pool.execute(
      'INSERT INTO gudang_list (bot_id, list_key, description) VALUES (?, ?, ?)',
      [botId, key, description]
    );
  },

  async ubah(botId, key, description) {
    const [res] = await pool.execute(
      'UPDATE gudang_list SET description = ? WHERE bot_id = ? AND list_key = ?',
      [description, botId, key]
    );
    return res;
  },

  async hapus(botId, key) {
    await pool.execute(
      'DELETE FROM gudang_list WHERE bot_id = ? AND list_key = ?',
      [botId, key]
    );
  },

  async daftar(botId) {
    const [rows] = await pool.execute(
      'SELECT list_key, description FROM gudang_list WHERE bot_id = ? ORDER BY list_key',
      [botId]
    );
    return rows;
  },
};

module.exports = { blacklist, warn, autoRespon, gudang };
