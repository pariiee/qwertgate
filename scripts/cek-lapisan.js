#!/usr/bin/env node
/**
 * Gate Tahap 0e/0D: engine/ dan plugins/ tidak boleh menulis SQL langsung,
 * dan tidak boleh menjalankan DDL (CREATE/ALTER/DROP TABLE, CREATE INDEX).
 *
 * Pengecualian DDL: engine/store/migrasi* (skrip migrasi panel, bukan jalur runtime).
 *
 * Jalankan dari root proyek:  node scripts/cek-lapisan.js
 */
const fs = require('fs');
const path = require('path');

const AKAR = path.join(__dirname, '..');
const SQL_LANGSUNG = [
  /require\(\s*['"][^'"]*config\/database['"]\s*\)/,
  /\bpool\.(execute|query|getConnection)\s*\(/,
];
const DDL = /\b(CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE|CREATE\s+INDEX|CREATE\s+UNIQUE\s+INDEX|DROP\s+INDEX)\b/i;
const DDL_DIIZINKAN = /engine[\\/]store[\\/]migrasi/i;

const pelanggaranSql = [];
const pelanggaranDdl = [];

function jelajah(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules') continue;
      jelajah(p);
    } else if (ent.name.endsWith('.js')) {
      const rel = path.relative(AKAR, p);
      // engine/store/ justru tempat SQL itu boleh berada.
      const bolehSql = /engine[\\/]store[\\/]/.test(rel);
      const baris = fs.readFileSync(p, 'utf8').split('\n');
      baris.forEach((teks, i) => {
        if (!bolehSql) {
          for (const pola of SQL_LANGSUNG) {
            if (pola.test(teks)) pelanggaranSql.push(`${rel}:${i + 1}: ${teks.trim()}`);
          }
        }
        if (DDL.test(teks) && !DDL_DIIZINKAN.test(rel)) {
          pelanggaranDdl.push(`${rel}:${i + 1}: ${teks.trim()}`);
        }
      });
    }
  }
}

jelajah(path.join(AKAR, 'engine'));
jelajah(path.join(AKAR, 'plugins'));

let gagal = false;

if (pelanggaranSql.length) {
  gagal = true;
  console.error('✗ akses DB langsung di luar engine/store/:');
  for (const p of pelanggaranSql) console.error('  ' + p);
} else {
  console.log('✓ engine/ dan plugins/ bebas SQL langsung');
}

if (pelanggaranDdl.length) {
  gagal = true;
  console.error('✗ DDL di engine/ atau plugins/ (harus lewat migrasi panel):');
  for (const p of pelanggaranDdl) console.error('  ' + p);
} else {
  console.log('✓ tidak ada DDL di engine/ dan plugins/');
}

process.exit(gagal ? 1 : 0);
