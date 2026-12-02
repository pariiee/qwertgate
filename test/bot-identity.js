'use strict';
const assert = require('assert');
const path = require('path');
const Module = require('module');
const loadAsli = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'uuid') return { v4: () => 'test-uuid' };
  return loadAsli.call(this, request, parent, isMain);
};

const bots = {
  2: { id: 2, user_id: 10, public_id: 'tg-slug', platform: 'telegram', bot_name: 'TG', bot_number: 'tg_bot', is_running: 1, status: 'connected', telegram_token: null, discord_token: null },
  3: { id: 3, user_id: 10, public_id: 'dc-slug', platform: 'discord', bot_name: 'DC', bot_number: null, is_running: 1, status: 'connected', telegram_token: null, discord_token: null },
};
const invalidated = [];
function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/database.js', {
  pool: {
    execute: async (sql, params = []) => {
      if (/SELECT id, user_id, public_id, platform,.*FROM bots/i.test(sql)) return [[bots[Number(params[0])]]];
      if (/SELECT \* FROM bots WHERE id = \?/i.test(sql)) return [[bots[Number(params[0])]]];
      return [{ affectedRows: 1 }];
    },
  },
});
palsukan('config/botSlug.js', { resolveBotId: async value => Number(value), pastikanSlug: async id => bots[id]?.public_id || null });
palsukan('config/engineBus.js', {});
palsukan('config/redisBus.js', { publishEvent() {} });
palsukan('config/pricingStore.js', { plans: () => [] });
palsukan('engine/groupDirectory.js', {
  invalidateGroups: async (botId, options) => { invalidated.push({ botId, options }); },
});

const { botIdentities } = require('../engine/runtime');
botIdentities.set(2, { id: 999, username: 'live_tg' });
botIdentities.set(3, { id: '777777777777777777', username: 'qwerty#0001' });
const controller = require('../controllers/botController');
function req(id, body = {}) { return { params: { id: String(id) }, body, user: { id: 10, role: 'user' } }; }
function res() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

(async () => {
  const tg = res();
  await controller.getBot(req(2), tg);
  assert.strictEqual(tg.statusCode, 200);
  assert.strictEqual(tg.body.bot.platform, 'telegram');
  assert.strictEqual(tg.body.bot.bot_number, 'tg_bot');
  assert.strictEqual(tg.body.bot.bot_username, 'live_tg');
  assert.strictEqual(typeof tg.body.bot.is_running, 'boolean');

  const dc = res();
  await controller.getBot(req(3), dc);
  assert.strictEqual(dc.body.bot.bot_username, 'qwerty#0001');

  const updated = res();
  await controller.updateBot(req(2, { bot_number: 'new_tg' }), updated);
  assert.strictEqual(updated.statusCode, 200);
  assert.strictEqual(invalidated.length, 1, 'ganti akun harus menginvalidasi cache tepat sekali');
  const options = invalidated[0].options;
  assert.strictEqual(options.deleteFiles, true);
  assert.strictEqual(options.deleteSettings, true);
  assert.strictEqual(options.clearObserved, true);
  assert.strictEqual(options.broadcast, true);
  assert.strictEqual(options.status.status, 'account_changed');

  bots[2].bot_number = 'new_tg';
  const unchanged = res();
  await controller.updateBot(req(2, { bot_number: 'new_tg' }), unchanged);
  assert.strictEqual(unchanged.statusCode, 200);
  assert.strictEqual(invalidated.length, 1, 'field akun yang nilainya tidak berubah tidak boleh menghapus cache/settings');

  console.log('✅ bot identity: bot_username dan invalidasi pergantian akun');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
