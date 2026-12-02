'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.GROUP_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qwerty-group-events-'));
function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/database.js', { pool: { execute: async () => [{ affectedRows: 1 }] } });
palsukan('engine/telegramEngine.js', { tgActiveGroups: new Map() });
const directory = require('../engine/groupDirectory');
const { activeGroupsPerBot } = require('../engine/runtime');

(async () => {
  const events = [];
  directory.setWsBroadcast(event => events.push(event));
  let calls = 0;
  const bot = { id: 1, platform: 'whatsapp', bot_number: '6281111111111' };
  const client = { group: { queryAllGroups: async () => { calls++; return [{ id: '11111@g.us', subject: 'Live', participants: [] }]; } } };
  await directory.refreshGroups(bot, { client, force: true });
  assert.strictEqual(calls, 1);

  await directory.invalidateGroups(bot.id, { deleteFiles: true, broadcast: true });
  assert.strictEqual(activeGroupsPerBot.get(bot.id).size, 0);
  assert.strictEqual(fs.existsSync(path.join(process.env.GROUP_CACHE_DIR, 'live-groups-1.json')), false);
  assert.strictEqual(fs.existsSync(path.join(process.env.GROUP_CACHE_DIR, 'active-groups-1.json')), false);
  assert.ok(events.some(e => e.botId === bot.id && e.type === 'groups' && Array.isArray(e.payload?.groups) && e.payload.groups.length === 0));

  await directory.refreshGroups(bot, { client, force: true });
  assert.strictEqual(calls, 2, 'invalidasi harus menghapus hasil cooldown');

  directory.recordTelegramRequest(2, '-10001', {
    user: { id: 123456, username: 'calon', first_name: 'Calon', last_name: 'Member' },
  });
  assert.deepStrictEqual(directory.listTelegramRequests(2, '-10001'), [{
    jid: '123456', nomor: '123456', nama: 'Calon Member', username: 'calon',
  }]);
  directory.removeTelegramRequest(2, '-10001', '123456');
  assert.deepStrictEqual(directory.listTelegramRequests(2, '-10001'), []);

  console.log('✅ group events: invalidasi, WebSocket, dan Telegram requests');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
