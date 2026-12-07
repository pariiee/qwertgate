#!/usr/bin/env node
/**
 * Migrasi tabel Undercover — HANYA MENAMBAH (idempotent, aman diulang).
 *
 *   uc_games    satu baris per game per grup (status, fase, deadline, kata,
 *               urutan giliran bicara)
 *   uc_players  pemain + peran + status hidup
 *   uc_aksi     suara voting & tebakan Mr. White per babak
 *   uc_setting  preferensi Mr. White per grup
 *
 * Tidak ada DROP / DELETE / MODIFY. Jalankan dari root proyek:
 *   node scripts/migrasi-uc.js
 */
require('dotenv').config();

const mysql = require('mysql2/promise');

const TABEL = {
  uc_games: `CREATE TABLE IF NOT EXISTS uc_games (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    bot_id INT UNSIGNED NOT NULL,
    group_jid VARCHAR(100) NOT NULL,
    status ENUM('lobby','bicara','voting','tebakan','selesai') NOT NULL DEFAULT 'lobby',
    babak INT UNSIGNED NOT NULL DEFAULT 0,
    deadline DATETIME NULL,
    poll_msg_id VARCHAR(128) NULL,
    host_jid VARCHAR(100) NOT NULL,
    pemenang VARCHAR(16) NULL,
    kata_sipil VARCHAR(64) NULL,
    kata_uc VARCHAR(64) NULL,
    white_aktif TINYINT(1) NOT NULL DEFAULT 1,
    tersangka_jid VARCHAR(100) NULL,
    antrian TEXT NULL,
    giliran INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_bot_grup (bot_id, group_jid),
    KEY idx_bot_deadline (bot_id, status, deadline)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  uc_players: `CREATE TABLE IF NOT EXISTS uc_players (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    game_id INT UNSIGNED NOT NULL,
    jid VARCHAR(100) NOT NULL,
    pn VARCHAR(64) NULL,
    nama VARCHAR(64) NOT NULL,
    nomor TINYINT UNSIGNED NOT NULL DEFAULT 0,
    peran VARCHAR(16) NULL,
    hidup TINYINT(1) NOT NULL DEFAULT 1,
    cara_mati VARCHAR(40) NULL,
    joined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_game_jid (game_id, jid),
    KEY idx_game (game_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  uc_aksi: `CREATE TABLE IF NOT EXISTS uc_aksi (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    game_id INT UNSIGNED NOT NULL,
    babak INT UNSIGNED NOT NULL,
    fase VARCHAR(10) NOT NULL,
    pelaku VARCHAR(100) NOT NULL,
    target VARCHAR(100) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_suara (game_id, babak, fase, pelaku),
    KEY idx_game (game_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  uc_setting: `CREATE TABLE IF NOT EXISTS uc_setting (
    bot_id INT UNSIGNED NOT NULL,
    group_jid VARCHAR(100) NOT NULL,
    white_aktif TINYINT(1) NOT NULL DEFAULT 1,
    PRIMARY KEY (bot_id, group_jid)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
};

/** Kolom yang ditambahkan setelah tabelnya terlanjur ada di server. */
const TAMBAHAN = {
  uc_games: [
    ['antrian', 'ADD COLUMN antrian TEXT NULL AFTER tersangka_jid'],
    ['giliran', 'ADD COLUMN giliran INT UNSIGNED NOT NULL DEFAULT 0 AFTER antrian'],
  ],
};

async function kolomAda(c, tabel, kolom) {
  const [r] = await c.execute(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [tabel, kolom]
  );
  return r[0].n > 0;
}

(async () => {
  const c = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASS || process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    multipleStatements: false,
  });

  console.log('tabel:');
  for (const [nama, ddl] of Object.entries(TABEL)) {
    await c.query(ddl);
    console.log(`  ✓ ${nama}`);
  }

  console.log('kolom:');
  for (const [nama, daftar] of Object.entries(TAMBAHAN)) {
    for (const [kolom, ddl] of daftar) {
      if (await kolomAda(c, nama, kolom)) {
        console.log(`  = ${nama}.${kolom} sudah ada`);
        continue;
      }
      await c.query(`ALTER TABLE ${nama} ${ddl}`);
      console.log(`  ✓ ${nama}.${kolom} ditambah`);
    }
  }

  for (const nama of Object.keys(TABEL)) {
    const [r] = await c.execute(`SELECT COUNT(*) AS n FROM \`${nama}\``);
    console.log(`  = ${nama}: ${r[0].n} baris`);
  }

  await c.end();
  console.log('\n✓ migrasi selesai');
})().catch((e) => {
  console.error('GAGAL:', e.code || e.message);
  process.exit(1);
});
