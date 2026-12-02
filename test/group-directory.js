'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwerty-group-directory-'));
process.env.GROUP_CACHE_DIR = cacheDir;

const queries = [];
function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/database.js', {
  pool: {
    execute: async (sql, params = []) => {
      queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (/SELECT (?:DISTINCT )?group_jid FROM group_settings/i.test(sql)) return [[{ group_jid: '-10001' }, { group_jid: '-10002' }, { group_jid: '-10003' }]];
      if (/SELECT (?:DISTINCT )?group_jid FROM bot_sewa/i.test(sql)) return [[{ group_jid: '-10004' }]];
      return [{ affectedRows: 1 }];
    },
  },
});

const tgActiveGroups = new Map([[93, new Set(['-10005'])]]);
palsukan('engine/telegramEngine.js', { tgActiveGroups });

const directory = require('../engine/groupDirectory');
const { activeGroupsPerBot } = require('../engine/runtime');

function grup(id) {
  return { id: `${id}@g.us`, subject: `Grup ${id}`, participants: [] };
}
function klien(daftar, counter) {
  return {
    group: {
      queryAllGroups: async () => {
        counter.calls++;
        return daftar;
      },
    },
  };
}

(async () => {
  const counterLama = { calls: 0 };
  const lima = ['11111', '22222', '33333', '44444', '55555'].map(grup);
  const pertama = await directory.refreshGroups(
    { id: 91, platform: 'whatsapp', bot_number: '6281111111111' },
    { client: klien(lima, counterLama), force: true }
  );
  assert.strictEqual(pertama.groups.length, 5, 'akun lama harus membaca lima grup live');
  assert.strictEqual(counterLama.calls, 1);

  const counterBaru = { calls: 0 };
  const kedua = await directory.refreshGroups(
    { id: 91, platform: 'whatsapp', bot_number: '6282222222222' },
    { client: klien([grup('22222')], counterBaru), force: true }
  );
  assert.deepStrictEqual(kedua.groups.map(g => g.jid), ['22222@g.us'], 'akun baru hanya boleh membawa satu grup live');
  assert.strictEqual(activeGroupsPerBot.get(91).size, 1, 'memory grup lama harus ikut terhapus');
  assert.strictEqual(activeGroupsPerBot.get(91).has('11111@g.us'), false);

  const persisted = JSON.parse(fs.readFileSync(path.join(cacheDir, 'live-groups-91.json'), 'utf8'));
  assert.strictEqual(persisted.identity, '6282222222222', 'cache live harus dikunci ke identitas akun baru');
  assert.deepStrictEqual(persisted.groups.map(g => g.jid), ['22222@g.us']);
  assert.ok(queries.some(q => /DELETE FROM group_settings WHERE bot_id = \?/i.test(q.sql)),
    'refresh live harus menghapus row grup lama dari group_settings');

  const dedupe = { calls: 0 };
  const botDedupe = { id: 92, platform: 'whatsapp', bot_number: '6283333333333' };
  const clientDedupe = klien([grup('33333')], dedupe);
  await Promise.all([
    directory.refreshGroups(botDedupe, { client: clientDedupe, force: true }),
    directory.refreshGroups(botDedupe, { client: clientDedupe, force: true }),
    directory.refreshGroups(botDedupe, { client: clientDedupe, force: true }),
  ]);
  assert.strictEqual(dedupe.calls, 1, 'request refresh bersamaan harus digabung');
  await directory.refreshGroups(botDedupe, { client: clientDedupe, force: true });
  assert.strictEqual(dedupe.calls, 1, 'cooldown tidak boleh memanggil platform lagi');

  const telegramClient = {
    me: { id: 999, username: 'new_bot' },
    instance: {
      getChat: async id => ({ id: Number(id), title: `TG ${id}`, type: 'supergroup', username: `room${String(id).slice(-1)}` }),
      getChatMember: async (id, userId) => {
        assert.strictEqual(userId, 999);
        if (id === '-10002') return { status: 'left' };
        if (id === '-10003') { const e = new Error('ETELEGRAM: 403 Forbidden: bot was kicked'); e.code = 'ETELEGRAM'; e.response = { statusCode: 403 }; throw e; }
        return { status: 'member' };
      },
      getChatMemberCount: async () => 12,
    },
  };
  const telegram = await directory.refreshGroups(
    { id: 93, platform: 'telegram', bot_number: 'new_bot' },
    { client: telegramClient, force: true }
  );
  assert.deepStrictEqual(telegram.groups.map(g => g.jid).sort(), ['-10001', '-10004', '-10005'], 'Telegram hanya boleh memuat chat yang masih diikuti bot');
  assert.ok(telegram.groups.every(g => g.jumlah === 12 && g.username), 'detail ringkas Telegram harus berisi jumlah dan username');

  const botDiscord = { id: 94, platform: 'discord', bot_username: 'qwerty#0001' };
  const discordLama = {
    user: { id: '777777777777777777', tag: 'qwerty#0001' },
    guilds: { cache: new Map([
      ['123456789012345678', { id: '123456789012345678', name: 'Server Lama', memberCount: 50, vanityURLCode: 'lama' }],
      ['223456789012345678', { id: '223456789012345678', name: 'Server Kedua', memberCount: 8, vanityURLCode: null }],
    ]) },
  };
  const dcPertama = await directory.refreshGroups(botDiscord, { client: discordLama, force: true });
  assert.strictEqual(dcPertama.identity, '777777777777777777', 'cache Discord harus memakai ID akun live');
  assert.strictEqual(dcPertama.groups.length, 2);

  const discordBaru = {
    user: { id: '888888888888888888', tag: 'qwerty#0002' },
    guilds: { cache: new Map([
      ['123456789012345678', { id: '123456789012345678', name: 'Server Lama', memberCount: 50, vanityURLCode: 'lama' }],
    ]) },
  };
  const dcKedua = await directory.refreshGroups(botDiscord, { client: discordBaru, force: true });
  assert.strictEqual(dcKedua.identity, '888888888888888888');
  assert.deepStrictEqual(dcKedua.groups.map(g => g.jid), ['123456789012345678'], 'akun Discord baru tidak boleh membawa guild akun lama');

  const botDetail = { id: 95, platform: 'whatsapp', bot_number: '6285555555555' };
  const clientDetail = klien([grup('55555')], { calls: 0 });
  await assert.rejects(
    directory.requireMember(botDetail, '66666@g.us', { client: clientDetail }),
    error => error.status === 404 && error.message === 'bot tidak berada di ruang ini',
    'grup yang tidak diikuti bot harus 404, bukan 502'
  );
  await assert.rejects(
    directory.requireMember({ id: 96, platform: 'whatsapp', bot_number: '6286666666666' }, '55555@g.us', { client: null }),
    error => error.status === 503,
    'client offline harus 503'
  );

  console.log('✅ group directory: ganti akun menimpa seluruh cache lama');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
