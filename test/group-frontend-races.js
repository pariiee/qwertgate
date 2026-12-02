'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const js = fs.readFileSync(path.join(__dirname, '../public/js/grup.js'), 'utf8');

assert.ok(/botReq/.test(js) && /rq\s*!==\s*S\.botReq/.test(js),
  'muatBot harus membuang respons yang datang terlambat');
assert.ok(/plat === 'whatsapp'[\s\S]*?:\s*\(b\.bot_username/.test(js),
  'Telegram/Discord harus mendahulukan identitas live bot_username');
assert.ok(/S\.bot\.dimuat[\s\S]*?S\.bot\.nomor[\s\S]*?nomor/.test(js) && /nomorBerganti[\s\S]*?null/.test(js),
  'pergantian identitas ke/dari null harus terdeteksi');
assert.ok(!/nomor\s*\|\|\s*S\.bot\.nomor/.test(js), 'identitas lama tidak boleh dipertahankan saat akun berubah');

const flush = js.match(/async function flush\(\) \{([\s\S]*?)\n  \}/);
assert.ok(flush, 'flush harus ditemukan');
assert.ok(/jid\s*=\s*S\.aktif/.test(flush[1]) && /ep\s*=\s*S\.epoch/.test(flush[1]),
  'flush harus mengikat ruang dan epoch asal');
assert.ok(/ep\s*!==\s*S\.epoch\s*\|\|\s*jid\s*!==\s*S\.aktif/.test(flush[1]),
  'flush harus berhenti jika ruang/akun berubah saat PATCH pending');

console.log('✅ group frontend races: bot response dan PATCH terikat konteks');
