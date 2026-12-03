#!/usr/bin/env node
/**
 * Gate Tahap 0e: engine/ dan plugins/ tidak boleh lagi menulis SQL langsung.
 * Semua akses DB harus lewat engine/store/ (operasi bernama).
 *
 * Jalankan dari root proyek:  node scripts/cek-lapisan.js
 */
const fs = require('fs');
const path = require('path');

const AKAR = path.join(__dirname, '..');
const TERLARANG = [
  /require\(\s*['"][^'"]*config\/database['"]\s*\)/,
  /\bpool\.(execute|query|getConnection)\s*\(/,
];
const pelanggaran = [];

function jelajah(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === 'store') continue;
      jelajah(p);
    } else if (ent.name.endsWith('.js')) {
      const baris = fs.readFileSync(p, 'utf8').split('\n');
      baris.forEach((teks, i) => {
        for (const pola of TERLARANG) {
          if (pola.test(teks)) pelanggaran.push(`${path.relative(AKAR, p)}:${i + 1}: ${teks.trim()}`);
        }
      });
    }
  }
}

jelajah(path.join(AKAR, 'engine'));
jelajah(path.join(AKAR, 'plugins'));

if (pelanggaran.length) {
  console.error('✗ akses DB langsung di luar engine/store/:');
  for (const p of pelanggaran) console.error('  ' + p);
  process.exit(1);
}
console.log('✓ engine/ dan plugins/ bebas SQL langsung');
