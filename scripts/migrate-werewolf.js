'use strict';

/**
 * scripts/migrate-werewolf.js — buat tabel Werewolf.
 * Jalankan sekali: node scripts/migrate-werewolf.js
 */

const { pool } = require('../config/database');

const TABEL = [
  `CREATE TABLE IF NOT EXISTS ww_games (
    id           INT NOT NULL AUTO_INCREMENT,
    bot_id       INT NOT NULL,
    group_jid    VARCHAR(64) NOT NULL,
    status       ENUM('lobby','malam','siang','selesai') NOT NULL DEFAULT 'lobby',
    hari         INT NOT NULL DEFAULT 0,
    deadline     DATETIME NULL,
    poll_msg_id  VARCHAR(128) NULL,
    host_jid     VARCHAR(64) NOT NULL DEFAULT '',
    pemenang     VARCHAR(16) NULL,
    created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    INDEX idx_bot_grup (bot_id, group_jid, status),
    INDEX idx_status_deadline (status, deadline)
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS ww_players (
    id         INT NOT NULL AUTO_INCREMENT,
    game_id    INT NOT NULL,
    jid        VARCHAR(64) NOT NULL,
    pn         VARCHAR(64) NULL,
    nama       VARCHAR(64) NOT NULL DEFAULT '',
    nomor      INT NOT NULL DEFAULT 0,
    peran      VARCHAR(16) NULL,
    hidup      TINYINT(1) NOT NULL DEFAULT 1,
    cara_mati  VARCHAR(40) NULL,
    joined_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_game_jid (game_id, jid),
    INDEX idx_game_nomor (game_id, nomor)
  ) ENGINE=InnoDB`,

  `CREATE TABLE IF NOT EXISTS ww_aksi (
    id         INT NOT NULL AUTO_INCREMENT,
    game_id    INT NOT NULL,
    hari       INT NOT NULL,
    fase       VARCHAR(10) NOT NULL,
    pelaku     VARCHAR(64) NOT NULL,
    target     VARCHAR(64) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_aksi (game_id, hari, fase, pelaku)
  ) ENGINE=InnoDB`,
];

(async () => {
  for (const sql of TABEL) {
    const nama = (sql.match(/ww_[a-z]+/) || ['?'])[0];
    await pool.query(sql);
    console.log('ok tabel', nama);
  }
  const [rows] = await pool.query(`SHOW TABLES LIKE 'ww_%'`);
  console.log('tabel ada:', rows.map((r) => Object.values(r)[0]).join(', '));
  await pool.end();
})().catch((e) => {
  console.error('MIGRASI GAGAL:', e.message);
  process.exit(1);
});
