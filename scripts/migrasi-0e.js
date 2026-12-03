#!/usr/bin/env node
/**
 * Migrasi Tahap 0c/0e — HANYA MENAMBAH (idempotent, aman diulang).
 *
 * Yang dikerjakan:
 *   - CREATE TABLE IF NOT EXISTS nodes, telegram_join_requests, group_ban,
 *     auto_respon, gudang_list  (DDL ini dulu menumpang di handler plugin,
 *     sekarang tanggung jawab panel);
 *   - ALTER TABLE group_settings ADD COLUMN left_at DATETIME NULL + index
 *     (soft delete grup yang ditinggalkan bot).
 *
 * Tidak ada DROP / DELETE / MODIFY. Jalankan dari root proyek:
 *   node scripts/migrasi-0e.js
 */
require('dotenv').config();

const mysql = require('mysql2/promise');

const TABEL = {
  nodes: `CREATE TABLE IF NOT EXISTS nodes (
    id VARCHAR(64) PRIMARY KEY,
    nama VARCHAR(100) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    dibuat DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    terakhir_online DATETIME NULL,
    versi VARCHAR(32) NULL,
    aktif TINYINT(1) NOT NULL DEFAULT 1
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  telegram_join_requests: `CREATE TABLE IF NOT EXISTS telegram_join_requests (
    bot_id INT NOT NULL,
    chat_id VARCHAR(32) NOT NULL,
    user_id VARCHAR(32) NOT NULL,
    username VARCHAR(255) NULL,
    nama VARCHAR(255) NULL,
    waktu BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (bot_id, chat_id, user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  group_ban: `CREATE TABLE IF NOT EXISTS group_ban (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    bot_id INT UNSIGNED NOT NULL,
    group_jid VARCHAR(100) NOT NULL,
    jid VARCHAR(100) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_group_ban (bot_id, group_jid, jid)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  auto_respon: `CREATE TABLE IF NOT EXISTS auto_respon (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    bot_id INT UNSIGNED NOT NULL,
    trigger_key VARCHAR(255) NOT NULL,
    response TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_bot (bot_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  gudang_list: `CREATE TABLE IF NOT EXISTS gudang_list (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    bot_id INT UNSIGNED NOT NULL,
    list_key VARCHAR(100) NOT NULL,
    description TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_bot (bot_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
};

async function kolomAda(c, tabel, kolom) {
  const [r] = await c.execute(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [tabel, kolom]
  );
  return r[0].n > 0;
}

async function indexAda(c, tabel, nama) {
  const [r] = await c.execute(
    `SELECT COUNT(*) AS n FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [tabel, nama]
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
  if (!(await kolomAda(c, 'group_settings', 'left_at'))) {
    await c.query('ALTER TABLE group_settings ADD COLUMN left_at DATETIME NULL');
    console.log('  + group_settings.left_at');
  } else {
    console.log('  = group_settings.left_at sudah ada');
  }

  if (!(await indexAda(c, 'group_settings', 'idx_bot_left'))) {
    await c.query('ALTER TABLE group_settings ADD INDEX idx_bot_left (bot_id, left_at)');
    console.log('  + index idx_bot_left');
  } else {
    console.log('  = index idx_bot_left sudah ada');
  }

  const [b] = await c.query('SELECT COUNT(*) AS n FROM bots WHERE node_id IS NULL');
  const [n] = await c.query('SELECT COUNT(*) AS n FROM nodes');
  console.log(`ringkas: bot tanpa node_id = ${b[0].n}, baris nodes = ${n[0].n}`);

  await c.end();
  console.log('\n✓ migrasi selesai');
})().catch((e) => {
  console.error('GAGAL:', e.code || e.message);
  process.exit(1);
});
