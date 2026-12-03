'use strict';

/**
 * Migrasi Tahap 0c — additive saja, idempotent, aman dijalankan berulang.
 *
 *   1. tabel `nodes`
 *   2. kolom `bots.node_id` (default 'local') + index
 *   3. baris node 'local'
 *
 * Tidak ada DROP / MODIFY / DELETE. Kalau semua sudah ada, script cuma melapor.
 * Jalankan dari /var/www/jadibot:  node scripts/migrasi-0c.js
 */

const { pool } = require('../config/database');

async function adaTabel(nama) {
  const [r] = await pool.execute(
    'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?',
    [nama]
  );
  return Number(r[0].n) > 0;
}

async function adaKolom(tabel, kolom) {
  const [r] = await pool.execute(
    'SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
    [tabel, kolom]
  );
  return Number(r[0].n) > 0;
}

async function adaIndex(tabel, index) {
  const [r] = await pool.execute(
    'SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?',
    [tabel, index]
  );
  return Number(r[0].n) > 0;
}

async function main() {
  const laporan = [];

  if (!(await adaTabel('nodes'))) {
    await pool.query(`
      CREATE TABLE nodes (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        nama VARCHAR(100) NOT NULL,
        token_hash CHAR(64) NULL,
        dibuat DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        terakhir_online DATETIME NULL,
        versi VARCHAR(32) NULL,
        aktif TINYINT(1) NOT NULL DEFAULT 1
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    laporan.push('BUAT tabel nodes');
  } else {
    laporan.push('tabel nodes sudah ada');
  }

  if (!(await adaKolom('bots', 'node_id'))) {
    await pool.query("ALTER TABLE bots ADD COLUMN node_id VARCHAR(64) NOT NULL DEFAULT 'local'");
    laporan.push('TAMBAH kolom bots.node_id');
  } else {
    laporan.push('kolom bots.node_id sudah ada');
  }

  if (!(await adaIndex('bots', 'idx_bots_node'))) {
    await pool.query('ALTER TABLE bots ADD INDEX idx_bots_node (node_id)');
    laporan.push('TAMBAH index idx_bots_node');
  } else {
    laporan.push('index idx_bots_node sudah ada');
  }

  await pool.execute(
    "INSERT INTO nodes (id, nama, versi, aktif) VALUES ('local', 'Panel (lokal)', NULL, 1) ON DUPLICATE KEY UPDATE nama = VALUES(nama)"
  );
  laporan.push("PASTIKAN baris node 'local'");

  const [nodes] = await pool.query('SELECT id, nama, aktif, dibuat FROM nodes ORDER BY id');
  const [kolom] = await pool.query("SHOW COLUMNS FROM bots LIKE 'node_id'");
  const [sebaran] = await pool.query('SELECT node_id, COUNT(*) AS n FROM bots GROUP BY node_id');

  console.log(JSON.stringify({ ok: true, langkah: laporan, nodes, kolom: kolom[0], sebaran }, null, 2));
}

main()
  .then(() => pool.end())
  .catch(err => { console.error('GAGAL:', err.message); process.exit(1); });
