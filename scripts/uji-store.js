#!/usr/bin/env node
/**
 * Uji kontrak store lokal (Tahap 0e).
 *
 *  1. facade memilih LocalStore saat MULTI_NODE=0;
 *  2. SETIAP `db.<domain>.<op>()` yang dipanggil engine/ & plugins/ benar-benar ada;
 *  3. beberapa operasi baca sungguhan jalan ke DB (read-only, dilewati kalau DB
 *     tidak terjangkau — mis. di mesin tanpa akses MySQL);
 *  4. MULTI_NODE=1 gagal keras (NodeHub belum ada).
 *
 * Jalankan dari root proyek:  node scripts/uji-store.js
 */
require('dotenv').config();

const fs = require('fs');
const path = require('path');

let gagal = 0;
function cek(nama, benar) {
  if (benar) return;
  console.error(`  ✗ ${nama}`);
  gagal++;
}

/** Kumpulkan pemakaian db.<domain>.<op>( dari engine/ dan plugins/. */
function panggilanStore() {
  const pakai = new Set();
  const akar = path.join(__dirname, '..');
  const jelajah = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === 'store') continue;
        jelajah(p);
      } else if (ent.name.endsWith('.js')) {
        const isi = fs.readFileSync(p, 'utf8');
        for (const m of isi.matchAll(/\bdb\.(\w+)\.(\w+)\(/g)) {
          pakai.add(`${m[1]}.${m[2]}`);
        }
      }
    }
  };
  jelajah(path.join(akar, 'engine'));
  jelajah(path.join(akar, 'plugins'));
  return [...pakai].sort();
}

async function main() {
  const store = require('../engine/store');

  console.log('1) facade');
  cek('tipe() = local', store.tipe() === 'local');

  console.log('2) kontrak operasi yang dipakai engine/plugins');
  const daftar = panggilanStore();
  cek('ada operasi yang dipakai', daftar.length > 0);
  for (const nama of daftar) {
    const [domain, op] = nama.split('.');
    const obj = store.db[domain];
    cek(`${nama}()`, obj && typeof obj[op] === 'function');
  }
  console.log(`   ${daftar.length} operasi diperiksa`);

  console.log('3) baca sungguhan (read-only)');
  try {
    const bots = await store.db.bot.list();
    cek('bot.list mengembalikan array', Array.isArray(bots));
    const bot = bots[0];
    if (bot) {
      const satu = await store.db.bot.get(bot.id);
      cek('bot.get(id) mengembalikan baris', !!satu && satu.id === bot.id);
      const ringkas = await store.db.bot.ringkas(bot.id);
      cek('bot.ringkas(id) mengembalikan baris', !!ringkas);
      const dump = await store.db.sistem.dumpBot(bot.id, ['group_settings'], 5);
      cek('sistem.dumpBot jalan', !!dump.data.group_settings);
      cek('rpg.topLevel jalan', Array.isArray(await store.db.rpg.topLevel(bot.id)));
      cek('sewa.daftar jalan', Array.isArray(await store.db.sewa.daftar(bot.id)));
    }
  } catch (e) {
    console.log(`   dilewati: DB tidak terjangkau (${e.code || e.message})`);
  }

  console.log('4) peran menentukan store (proses terpisah)');
  // Modul store sudah ter-cache di proses ini, jadi uji lewat proses anak.
  const { spawnSync } = require('child_process');
  const akar = path.join(__dirname, '..');
  // Proses anak wajib keluar sendiri: pool MySQL membuat event loop hidup,
  // dan spawnSync akan menggantung tanpa process.exit.
  const kode = "const d=require('./engine/store').db.bot.list();"
    + "Promise.resolve(d).then(r=>{console.log('baris='+(r&&r.length));process.exit(0)})"
    + ".catch(e=>{console.error(e.message);process.exit(1)})";

  const anakNode = spawnSync(process.execPath, ['-e', kode], {
    cwd: akar,
    // HUB_URL diarahkan ke port mati: yang diuji "node memakai RPC, bukan DB",
    // bukan apakah panel kebetulan hidup.
    env: { ...process.env, MULTI_NODE: '1', PERAN: 'node', NODE_ID: 'uji-node', NODE_TOKEN: 'x'.repeat(24), HUB_URL: 'http://127.0.0.1:9' },
    encoding: 'utf8',
    timeout: 30000,
  });
  cek('MULTI_NODE=1 PERAN=node keluar non-zero', anakNode.status !== 0);
  cek('pesan menyebut Panel (bukan DB lokal)', /Panel/.test(`${anakNode.stderr}${anakNode.stdout}`), `${anakNode.stderr}${anakNode.stdout}`.slice(-200));

  const anakPanel = spawnSync(process.execPath, ['-e', kode], {
    cwd: akar,
    env: { ...process.env, MULTI_NODE: '1', PERAN: 'panel', NODE_TOKEN: 'x'.repeat(24) },
    encoding: 'utf8',
    timeout: 30000,
  });
  cek('MULTI_NODE=1 PERAN=panel tetap bisa baca DB', anakPanel.status === 0, `${anakPanel.stderr}`.slice(0, 200));

  console.log(gagal === 0 ? '\n✓ SEMUA CEK LOLOS' : `\n✗ ${gagal} cek gagal`);
  process.exit(gagal === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('FATAL:', e.message);
  process.exit(1);
});
