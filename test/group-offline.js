'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.GROUP_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qwerty-group-offline-'));
function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/database.js', { pool: { execute: async () => [{ affectedRows: 1 }] } });
palsukan('engine/telegramEngine.js', { tgActiveGroups: new Map() });
const directory = require('../engine/groupDirectory');

(async () => {
  const waBot = { id: 1, platform: 'whatsapp', bot_number: '6281111111111' };
  const waClient = { group: { queryAllGroups: async () => [{ id: '11111@g.us', subject: 'Live', participants: [] }] } };
  await directory.refreshGroups(waBot, { client: waClient, force: true });
  await assert.rejects(
    directory.refreshGroups(waBot, { client: null, force: true }),
    error => error.status === 503,
    'cache fresh tidak boleh menutupi client WhatsApp yang offline'
  );

  let ready = true;
  const dcClient = {
    user: { id: '777777777777777777', tag: 'dc#0001' },
    isReady: () => ready,
    guilds: { cache: new Map([['123456789012345678', { id: '123456789012345678', name: 'DC', memberCount: 2 }]]) },
  };
  const dcBot = { id: 2, platform: 'discord', bot_username: 'dc#0001' };
  await directory.refreshGroups(dcBot, { client: dcClient, force: true });
  ready = false;
  await assert.rejects(
    directory.refreshGroups(dcBot, { client: dcClient, force: true }),
    error => error.status === 503,
    'Discord gateway not-ready harus 503 walau ada cache'
  );

  const dcTanpaIdentitas = { id: 3, platform: 'discord', bot_number: null, bot_username: null };
  await assert.rejects(
    directory.refreshGroups(dcTanpaIdentitas, { client: { ...dcClient, user: null }, force: true }),
    error => error.status === 503,
    'Discord tanpa user saat reconnect harus 503, bukan 409 identitas'
  );

  console.log('✅ group offline: cache tidak menutupi client mati');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
