'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.GROUP_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qwerty-telegram-alias-'));
const queries = [];
function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/database.js', { pool: { execute: async (sql, params = []) => {
  queries.push({ sql, params });
  if (/group_settings/i.test(sql) && /SELECT/i.test(sql) && /DISTINCT/i.test(sql)) return [[{ group_jid: '-10001' }, { group_jid: '@room_alias' }]];
  if (/bot_sewa/i.test(sql) && /SELECT/i.test(sql)) return [[]];
  return [{ affectedRows: 1 }];
} } });
palsukan('engine/telegramEngine.js', { tgActiveGroups: new Map() });
const directory = require('../engine/groupDirectory');

(async () => {
  const me = { id: 999, username: 'alias_bot' };
  const client = {
    me,
    instance: {
      getChat: async id => ({ id: -10001, title: 'Alias Room', type: 'supergroup', username: 'room_alias' }),
      getChatMember: async () => ({ status: 'member' }),
      getChatMemberCount: async () => 9,
    },
  };
  const bot = { id: 1, platform: 'telegram', bot_number: 'alias_bot' };
  const live = await directory.refreshGroups(bot, { client, force: true });
  assert.strictEqual(live.groups.length, 1, 'numeric ID dan alias untuk chat yang sama harus didedup');
  assert.strictEqual(live.groups[0].jid, '-10001');

  const member = await directory.requireMember(bot, '@room_alias', { client });
  assert.strictEqual(member.group.jid, '-10001', 'alias harus cocok ke chat numerik yang sama');

  const deletion = queries.find(q => /DELETE FROM group_settings/i.test(q.sql));
  assert.ok(deletion, 'cache replacement harus membersihkan setting lama');
  assert.ok(deletion.params.includes('@room_alias') || deletion.params.includes('room_alias'),
    'row setting beralias tidak boleh terhapus saat canonical ID berubah numerik');

  console.log('✅ Telegram alias: dedup, requireMember, dan setting aman');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
