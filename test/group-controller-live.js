'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwerty-group-controller-'));
process.env.GROUP_CACHE_DIR = cacheDir;
const botRow = { id: 1, user_id: 10, platform: 'whatsapp', bot_name: 'WA', bot_number: '6281111111111', prefix: '.', status: 'connected', is_running: 1 };

function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/database.js', {
  pool: {
    execute: async (sql) => {
      if (/SELECT id, user_id, platform, bot_name, bot_number, prefix FROM bots/i.test(sql)) return [[botRow]];
      if (/SELECT group_jid FROM group_settings WHERE bot_id/i.test(sql)) {
        return [['11111', '22222', '33333', '44444', '55555'].map(group_jid => ({ group_jid }))];
      }
      if (/SELECT \* FROM group_settings/i.test(sql)) return [[]];
      return [{ affectedRows: 1 }];
    },
  },
});
palsukan('config/plan.js', { ADMIN_ROLE: 'king' });
palsukan('engine/telegramEngine.js', { tgActiveGroups: new Map() });

const { activeBots, activeGroupsPerBot } = require('../engine/runtime');
const liveGroup = { id: '22222@g.us', subject: 'Hanya Live', participants: [{ jid: '6281111111111@s.whatsapp.net', admin: 'admin' }] };
const client = {
  group: {
    queryAllGroups: async () => [liveGroup],
    queryGroupMetadata: async jid => {
      if (jid !== liveGroup.id) { const e = new Error('403 forbidden'); e.status = 403; throw e; }
      return liveGroup;
    },
    queryMembershipApprovalRequests: async () => [],
    queryInviteCode: async () => 'invite',
  },
};
activeBots.set(1, client);
activeGroupsPerBot.set(1, new Map(['11111', '22222', '33333', '44444', '55555'].map(id => [`${id}@g.us`, `Lama ${id}`])));
fs.writeFileSync(path.join(cacheDir, 'active-groups-1.json'), JSON.stringify({ '11111@g.us': 'Lama 11111' }));

const controller = require('../controllers/groupController');
function req(params = {}) {
  return { params: { id: '1', ...params }, query: { refresh: '1' }, body: {}, user: { id: 10, role: 'user' } };
}
function res() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

(async () => {
  const listRes = res();
  await controller.listGroups(req(), listRes);
  assert.strictEqual(listRes.statusCode, 200);
  assert.deepStrictEqual(listRes.body.groups.map(g => g.jid), ['22222@g.us'], 'list harus live, bukan gabungan cache lama');
  assert.strictEqual(listRes.body.groups[0].nama, 'Hanya Live');
  assert.ok(Object.prototype.hasOwnProperty.call(listRes.body.groups[0], 'jumlah'));
  assert.ok(Object.prototype.hasOwnProperty.call(listRes.body.groups[0], 'username'));

  const detailRes = res();
  await controller.detailGroup(req({ jid: encodeURIComponent('11111@g.us') }), detailRes);
  assert.strictEqual(detailRes.statusCode, 404, 'grup lama yang tidak diikuti bot harus 404');
  assert.deepStrictEqual(detailRes.body, { ok: false, error: 'bot tidak berada di ruang ini' });

  console.log('✅ group controller: list live dan detail non-member 404');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
