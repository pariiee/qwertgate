'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.GROUP_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qwerty-group-platforms-'));
const bots = {
  2: { id: 2, user_id: 10, platform: 'telegram', bot_name: 'TG', bot_number: 'tg_bot', bot_username: 'tg_bot', prefix: '/', status: 'connected', is_running: 1 },
  3: { id: 3, user_id: 10, platform: 'discord', bot_name: 'DC', bot_number: null, bot_username: null, prefix: '!', status: 'connected', is_running: 1 },
};
function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/database.js', {
  pool: {
    execute: async (sql, params = []) => {
      if (/FROM bots WHERE id = \?/i.test(sql)) return [[bots[Number(params[0])]]];
      if (/SELECT \* FROM group_settings/i.test(sql)) return [[]];
      if (/SELECT (?:DISTINCT )?group_jid FROM group_settings/i.test(sql)) return [[{ group_jid: '-10001' }]];
      if (/SELECT (?:DISTINCT )?group_jid FROM bot_sewa/i.test(sql)) return [[]];
      return [{ affectedRows: 1 }];
    },
  },
});
palsukan('config/plan.js', { ADMIN_ROLE: 'king' });
palsukan('engine/telegramEngine.js', { tgActiveGroups: new Map([[2, new Set(['-10001'])]]) });
const activeDiscordBots = new Map();
palsukan('engine/discordEngine.js', { activeDiscordBots });

const { activeBots } = require('../engine/runtime');
const me = { id: 999, username: 'tg_bot', first_name: 'TG Bot' };
activeBots.set(2, {
  me,
  instance: {
    getMe: async () => me,
    getChat: async id => ({ id: Number(id), title: 'TG Live', description: 'Deskripsi TG', type: 'supergroup', username: 'tgroom', permissions: { can_send_messages: false } }),
    getChatMember: async () => ({ status: 'administrator' }),
    getChatMemberCount: async () => 42,
    getChatAdministrators: async () => [
      { user: { id: 1000, username: 'owner', first_name: 'Owner' }, status: 'creator' },
      { user: me, status: 'administrator' },
    ],
  },
});
const member = (id, username, admin = false) => ({
  id,
  displayName: username,
  user: { id, username, tag: `${username}#0001` },
  permissions: { has: flag => admin && flag === 'Administrator' },
});
const guild = {
  id: '123456789012345678', name: 'DC Live', description: 'Deskripsi DC', memberCount: 3,
  ownerId: '1000', createdTimestamp: 1700000000000, vanityURLCode: 'dcroom',
  members: {
    fetch: async () => new Map([
      ['1000', member('1000', 'owner', true)],
      ['1001', member('1001', 'member1')],
      ['777777777777777777', member('777777777777777777', 'qwerty')],
    ]),
  },
};
activeDiscordBots.set(3, {
  user: { id: '777777777777777777', tag: 'qwerty#0001' },
  guilds: { cache: new Map([[guild.id, guild]]) },
});

const controller = require('../controllers/groupController');
function req(id, params = {}, body = {}) {
  return { params: { id: String(id), ...params }, query: { refresh: '1' }, body, user: { id: 10, role: 'user' } };
}
function res() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

(async () => {
  const tgList = res();
  await controller.listGroups(req(2), tgList);
  assert.strictEqual(tgList.statusCode, 200, tgList.body?.error || 'list Telegram harus didukung');
  assert.deepStrictEqual(tgList.body.groups.map(g => g.jid), ['-10001']);

  const tgDetail = res();
  await controller.detailGroup(req(2, { jid: '-10001' }), tgDetail);
  assert.strictEqual(tgDetail.statusCode, 200, tgDetail.body?.error || 'detail Telegram harus didukung');
  assert.strictEqual(tgDetail.body.group.nama, 'TG Live');
  assert.strictEqual(tgDetail.body.group.jumlah, 42);
  assert.strictEqual(tgDetail.body.group.batasKirim, true);
  assert.strictEqual(tgDetail.body.group.peserta[0].peran, 'superadmin');
  assert.ok(tgDetail.body.group.peserta.every(p => p.jid && p.nomor && p.nama && p.peran));

  const tgTambah = res();
  await controller.aksiGroup(req(2, { jid: '-10001' }, { aksi: 'tambah', peserta: ['123456'] }), tgTambah);
  assert.strictEqual(tgTambah.statusCode, 400);
  assert.match(tgTambah.body.error, /Telegram.*tidak (?:mendukung|bisa)|tidak (?:mendukung|bisa).*Telegram/i);

  const dcList = res();
  await controller.listGroups(req(3), dcList);
  assert.strictEqual(dcList.statusCode, 200, dcList.body?.error || 'list Discord harus didukung');
  assert.deepStrictEqual(dcList.body.groups.map(g => g.jid), [guild.id]);

  const dcDetail = res();
  await controller.detailGroup(req(3, { jid: guild.id }), dcDetail);
  assert.strictEqual(dcDetail.statusCode, 200, dcDetail.body?.error || 'detail Discord harus didukung');
  assert.strictEqual(dcDetail.body.group.nama, 'DC Live');
  assert.strictEqual(dcDetail.body.group.peserta.length, 3);
  assert.strictEqual(dcDetail.body.group.peserta[0].peran, 'superadmin');

  for (const aksi of ['tambah', 'close', 'open', 'setujui', 'tolak', 'promote', 'demote']) {
    const unsupported = res();
    await controller.aksiGroup(req(3, { jid: guild.id }, { aksi, peserta: ['1001'] }), unsupported);
    assert.strictEqual(unsupported.statusCode, 400, `Discord ${aksi} harus 400`);
    assert.match(unsupported.body.error, /Discord/i);
  }

  console.log('✅ group platforms: Telegram/Discord live, detail, dan aksi unsupported');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
