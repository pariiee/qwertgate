'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.GROUP_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qwerty-group-actions-'));
function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/plan.js', { ADMIN_ROLE: 'king' });
palsukan('engine/telegramEngine.js', { tgActiveGroups: new Map() });
palsukan('config/database.js', { pool: { execute: async (sql) => {
  if (/SELECT id, user_id, platform, bot_name, bot_number, prefix FROM bots/i.test(sql)) {
    return [[{ id: 1, user_id: 10, platform: 'whatsapp', bot_name: 'WA', bot_number: '6281111111111', prefix: '.' }]];
  }
  return [{ affectedRows: 1 }];
} } });

const { activeBots } = require('../engine/runtime');
let joinCalls = 0;
const client = {
  group: {
    queryAllGroups: async () => [{ id: '11111@g.us', subject: 'Lama', participants: [] }],
    joinGroupViaInvite: async code => {
      assert.strictEqual(code, 'invite-code');
      joinCalls++;
      return { id: '99999@g.us', subject: 'Baru', participants: [] };
    },
  },
};
activeBots.set(1, client);
const controller = require('../controllers/groupController');
const directory = require('../engine/groupDirectory');

(async () => {
  const response = {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await controller.aksiGroup({
    params: { id: '1', jid: '99999@g.us' }, query: {}, user: { id: 10, role: 'user' },
    body: { aksi: 'gabung', kode: 'invite-code' },
  }, response);
  assert.strictEqual(response.statusCode, 200, response.body?.error || 'gabung lewat invite harus boleh untuk nonmember');
  assert.strictEqual(joinCalls, 1);

  let calls = 0;
  const bot = { id: 2, platform: 'whatsapp', bot_number: '6282222222222' };
  const eventClient = { group: { queryAllGroups: async () => { calls++; return [{ id: '22222@g.us', subject: 'Live', participants: [] }]; } } };
  directory.scheduleSync(bot, { client: eventClient, delayMs: 5 });
  await new Promise(r => setTimeout(r, 35));
  directory.scheduleSync(bot, { client: eventClient, delayMs: 5 });
  await new Promise(r => setTimeout(r, 35));
  assert.strictEqual(calls, 1, 'event kedua dalam cooldown tidak boleh query platform lagi');

  console.log('✅ group actions: gabung nonmember dan cooldown event');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
