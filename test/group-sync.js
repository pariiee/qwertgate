'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.GROUP_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qwerty-group-sync-'));
function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/database.js', { pool: { execute: async () => [{ affectedRows: 1 }] } });
palsukan('engine/telegramEngine.js', { tgActiveGroups: new Map() });
const directory = require('../engine/groupDirectory');

(async () => {
  const events = [];
  directory.setWsBroadcast(event => events.push(event));
  let calls = 0;
  const bot = { id: 1, platform: 'whatsapp', bot_number: '6281111111111' };
  const client = { group: { queryAllGroups: async () => { calls++; return [{ id: '11111@g.us', subject: 'Live', participants: [] }]; } } };

  await directory.syncOnConnect(bot, { client });
  assert.strictEqual(calls, 1);
  const clearIndex = events.findIndex(e => e.type === 'groups' && e.payload?.cleared);
  const readyIndex = events.findIndex(e => e.type === 'groups' && e.payload?.groups?.length === 1);
  assert.ok(clearIndex >= 0 && readyIndex > clearIndex, 'event kosong harus datang sebelum daftar live baru');

  directory.scheduleSync(bot, { client, delayMs: 5 });
  directory.scheduleSync(bot, { client, delayMs: 5 });
  directory.scheduleSync(bot, { client, delayMs: 5 });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.strictEqual(calls, 1, 'event beruntun harus didebounce dan tunduk pada cooldown');

  const gagal = await directory.syncOnConnect(bot, {
    client: { group: { queryAllGroups: async () => { throw new Error('offline'); } } },
  });
  assert.strictEqual(gagal.ok, false);
  assert.strictEqual(fs.existsSync(path.join(process.env.GROUP_CACHE_DIR, 'live-groups-1.json')), false,
    'reconnect gagal tidak boleh meninggalkan file live lama');
  assert.strictEqual(fs.existsSync(path.join(process.env.GROUP_CACHE_DIR, 'active-groups-1.json')), false,
    'reconnect gagal tidak boleh meninggalkan file legacy lama');

  console.log('✅ group sync: reconnect dan event membership realtime');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
