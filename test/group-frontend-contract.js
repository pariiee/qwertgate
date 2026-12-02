'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/grup.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'public/js/grup.js'), 'utf8');
const controller = fs.readFileSync(path.join(root, 'controllers/groupController.js'), 'utf8');

assert.ok(html.includes('/assets/grup.css?v=live1'), 'CSS Ruang harus punya cache-bust live1');
assert.ok(html.includes('/js/grup.js?v=live1'), 'JS Ruang harus punya cache-bust live1');
assert.ok(html.includes('id="st-sync-sub"'), 'label sumber sinkronisasi harus dinamis');
assert.ok(!/on(?:click|load|change|submit)\s*=/i.test(html), 'inline event handler dilarang CSP');

assert.ok(js.includes("whatsapp:") && js.includes("telegram:") && js.includes("discord:"), 'frontend harus mendukung tiga platform');
assert.ok(js.includes("?refresh=1&_t="), 'frontend harus selalu meminta live list dengan cache-bust');
assert.ok(js.includes("msg.type === 'status'") && js.includes("/^group/.test(msg.type)"), 'frontend harus mendengarkan status dan groups');
assert.ok(js.includes('b.bot_username'), 'frontend harus membaca identitas Telegram/Discord');
assert.ok(!/b\.is_running\s*\?\s*['"]connected['"]/.test(js), 'is_running tidak boleh memaksa status online');
assert.ok(js.includes("P().nama") && js.includes("$('st-sync-sub')"), 'label platform harus mengikuti bot aktif');
assert.ok(!/status\(502\)|gagal\([^\n]*502/.test(controller), 'controller tidak boleh lagi mengembalikan 502 untuk Ruang');
assert.ok(controller.includes("bot tidak berada di ruang ini") || fs.readFileSync(path.join(root, 'engine/groupDirectory.js'), 'utf8').includes("bot tidak berada di ruang ini"));

console.log('✅ group frontend contract: live, multi-platform, CSP, dan cache-bust');
