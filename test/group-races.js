'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.GROUP_CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qwerty-group-races-'));
const dbGates = new Map();
const dbCalls = [];
function palsukan(modul, ekspor) {
  const file = require.resolve(path.join(__dirname, '..', modul));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: ekspor };
}
palsukan('config/database.js', { pool: { execute: async (sql, params = []) => {
  dbCalls.push({ sql, params });
  for (const [jid, gate] of dbGates) {
    if (params.includes(jid)) await gate.promise;
  }
  return [{ affectedRows: 1 }];
} } });
palsukan('engine/telegramEngine.js', { tgActiveGroups: new Map() });
const directory = require('../engine/groupDirectory');

(async () => {
  const events = [];
  directory.setWsBroadcast(event => events.push(event));
  let oldCalls = 0;
  const bot = { id: 1, platform: 'whatsapp', bot_number: '6281111111111' };
  const oldClient = {
    group: { queryAllGroups: async () => { oldCalls++; return [{ id: '11111@g.us', subject: 'Akun Lama', participants: [] }]; } },
  };

  directory.scheduleSync(bot, { client: oldClient, delayMs: 15 });
  await directory.invalidateGroups(bot.id, {
    deleteFiles: true, clearObserved: true, broadcast: true,
    status: { status: 'account_changed', bot_number: '6282222222222' },
  });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.strictEqual(oldCalls, 0, 'timer client lama harus dibatalkan saat invalidasi');
  assert.strictEqual(events.filter(e => e.type === 'groups' && e.payload?.groups?.some(g => g.nama === 'Akun Lama')).length, 0,
    'client lama tidak boleh broadcast grup setelah pergantian akun');

  const defer = () => {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
  };
  const waitFor = async predicate => {
    for (let i = 0; i < 60; i++) {
      if (predicate()) return;
      await new Promise(r => setTimeout(r, 5));
    }
    throw new Error('timeout menunggu kondisi race');
  };
  const botRace = { id: 2, platform: 'whatsapp', bot_number: '6283333333333' };
  let newCalls = 0;
  const oldRaceClient = { group: { queryAllGroups: async () => [{ id: '11111@g.us', subject: 'Tulisan Lama', participants: [] }] } };
  const newRaceClient = { group: { queryAllGroups: async () => { newCalls++; return [{ id: '22222@g.us', subject: 'Tulisan Baru', participants: [] }]; } } };
  const oldGate = defer();
  const newGate = defer();
  dbGates.set('11111@g.us', oldGate);
  dbGates.set('22222@g.us', newGate);
  events.length = 0;

  let oldError = null;
  const oldPromise = directory.refreshGroups(botRace, { client: oldRaceClient, force: true }).catch(e => { oldError = e; });
  await waitFor(() => dbCalls.some(q => q.params.includes('11111@g.us')));
  const invalidating = directory.invalidateGroups(botRace.id, { deleteFiles: true, broadcast: true });
  const newPromise = directory.refreshGroups(botRace, { client: newRaceClient, force: true });
  oldGate.resolve();
  await Promise.all([invalidating, oldPromise]);
  await waitFor(() => dbCalls.some(q => q.params.includes('22222@g.us')));
  const dedupedPromise = directory.refreshGroups(botRace, { client: newRaceClient, force: true });
  newGate.resolve();
  const [newResult] = await Promise.all([newPromise, dedupedPromise]);

  assert.ok(oldError && oldError.status === 409, 'operasi lama harus ditolak setelah invalidasi');
  assert.strictEqual(newCalls, 1, 'finally operasi lama tidak boleh menghapus dedupe operasi baru');
  assert.deepStrictEqual(newResult.groups.map(g => g.jid), ['22222@g.us']);
  assert.strictEqual(events.filter(e => e.type === 'groups' && e.payload?.groups?.some(g => g.nama === 'Tulisan Lama')).length, 0,
    'tulisan lama tidak boleh broadcast setelah invalidasi');

  console.log('✅ group race: timer akun lama dibatalkan');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
