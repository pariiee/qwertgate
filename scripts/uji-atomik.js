#!/usr/bin/env node
'use strict';
/**
 * scripts/uji-atomik.js — butir B: uji atomicity db.rpg.ubah (delta) paralel.
 *
 * Memakai SATU baris uji khusus (bot_id 999999, jid uji) dan menghapusnya lagi.
 * Tidak menyentuh baris bot pelanggan.
 *
 *   node scripts/uji-atomik.js
 */
require('dotenv').config();
const { db } = require('../engine/store');
const { pool } = require('../config/database');

const BOT = 999999;
const JID = 'uji-atomik@s.whatsapp.net';
const N = 50;

(async () => {
  console.log(`uji atomik: bot_id=${BOT} jid=${JID} n=${N}`);
  // rpg_members punya FK ke bots.id → perlu baris bot uji sementara.
  const [[pemilik]] = await pool.execute('SELECT user_id FROM bots WHERE id = 4');
  await pool.execute('DELETE FROM bots WHERE id = ?', [BOT]);
  await pool.execute(
    'INSERT INTO bots (id, user_id, platform, bot_name, status, is_running) VALUES (?,?,?,?,?,0)',
    [BOT, pemilik.user_id, 'whatsapp', 'BOT UJI atomik', 'disconnected']
  );
  await pool.execute('DELETE FROM rpg_members WHERE bot_id = ? AND jid = ?', [BOT, JID]);
  await db.rpg.pastikan(BOT, JID, 'uji-atomik');
  await db.rpg.ubah(BOT, JID, { money: 0, registered: 1 });
  const awal = await db.rpg.find(BOT, JID);
  console.log(`sebelum : money=${awal.money}`);

  const t0 = Date.now();
  const naik = await Promise.all(
    Array.from({ length: N }, () => db.rpg.ubah(BOT, JID, {}, { tambah: { money: 1 } }))
  );
  const setelahNaik = (await db.rpg.find(BOT, JID)).money;
  console.log(`${N}x +1  : money=${setelahNaik}  (harus ${awal.money + N})  ${Date.now() - t0}ms  affectedRows=${naik.map(r => r && r.affectedRows).join(',')}`);

  const t1 = Date.now();
  const turun = await Promise.all(
    Array.from({ length: N }, () => db.rpg.ubah(BOT, JID, {}, { tambah: { money: -1 } }))
  );
  const akhir = (await db.rpg.find(BOT, JID)).money;
  console.log(`${N}x -1  : money=${akhir}  (harus ${awal.money})  ${Date.now() - t1}ms  affectedRows=${turun.map(r => r && r.affectedRows).join(',')}`);

  const okNaik = setelahNaik === awal.money + N;
  const okTurun = akhir === awal.money;
  console.log(`hasil   : ${okNaik && okTurun ? '✓ TIDAK ADA UPDATE HILANG' : '✗ ADA UPDATE HILANG'}`);

  await pool.execute('DELETE FROM rpg_members WHERE bot_id = ? AND jid = ?', [BOT, JID]);
  await pool.execute('DELETE FROM bots WHERE id = ?', [BOT]);
  const sisa = await db.rpg.find(BOT, JID);
  console.log(`bersih  : baris uji ${sisa ? 'MASIH ADA' : 'sudah dihapus'}`);
  await pool.end();
  process.exit(okNaik && okTurun ? 0 : 1);
})().catch(async (e) => {
  console.error('GAGAL:', e.message);
  try {
    await pool.execute('DELETE FROM rpg_members WHERE bot_id = ? AND jid = ?', [BOT, JID]);
    await pool.execute('DELETE FROM bots WHERE id = ?', [BOT]);
  } catch {}
  process.exit(1);
});
