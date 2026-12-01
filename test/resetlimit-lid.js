'use strict';

const assert = require('assert');
const Module = require('module');

const members = [
  { bot_id: 4, jid: '238111111111111@lid', lim: 0 },
  { bot_id: 4, jid: '238222222222222@lid', lim: 1 },
];
const queries = [];

const pool = {
  async execute(sql, params = []) {
    if (/^SELECT jid FROM blacklist/.test(sql) || /^SELECT group_jid, member_jid/.test(sql)) {
      return [[]];
    }
    if (/^UPDATE rpg_members SET lim = \? WHERE bot_id = \? AND jid IN \(/.test(sql)) {
      queries.push({ sql, params });
      const ids = params.slice(2);
      let affectedRows = 0;
      for (const member of members) {
        if (member.bot_id === params[1] && ids.includes(member.jid)) {
          member.lim = params[0];
          affectedRows++;
        }
      }
      return [{ affectedRows }];
    }
    throw new Error(`Query tidak diduga dalam tes: ${sql}`);
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent?.filename?.endsWith('/plugins/whatsapp/05-owner.js')) {
    const stubs = {
      axios: {},
      '../../config/database': { pool },
      '../../config/mess': { ownerOnly: 'khusus owner' },
      '../../engine/sticker': { addStickerExif: async (x) => x },
      '../../engine/pendingSewa': { markPendingSewa() {} },
      '../../engine/api': { uploadInfo() {} },
      '../../engine/thumbnail': { genThumbnail() {} },
      'zapo-js': { proto: {} },
      './03-fun-rpg': { getRankByLevel() { return null; } },
      './01-info': { ALL_COMMANDS: [], CATS: {}, CAT_KEYS: [], catLabel: (x) => x },
    };
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
  }
  return originalLoad.call(this, request, parent, isMain);
};

let ownerHandler;
try {
  ownerHandler = require('../plugins/whatsapp/05-owner');
} finally {
  Module._load = originalLoad;
}

(async () => {
  const replies = [];
  const participants = members.map((member) => ({ jid: member.jid }));
  const ctx = {
    isCmd: true,
    command: 'resetlimit',
    args: [],
    body: '.resetlimit',
    botData: { id: 4, prefix: '.', owner_number: '628111' },
    jid: '120363000000000000@g.us',
    sender: '628111@s.whatsapp.net',
    isGroup: true,
    msg: { message: { extendedTextMessage: { contextInfo: {} } } },
    reply: async (text) => replies.push(text),
    react: async () => {},
    client: {
      group: {
        queryGroupMetadata: async () => ({ participants }),
      },
      message: { send: async () => {} },
    },
  };

  const handled = await ownerHandler(ctx);
  assert.strictEqual(handled, true, 'command harus ditangani plugin owner');
  assert.ok(
    replies.some((text) => text.includes('✅ *RESET LIMIT*')),
    `grup LID harus berhasil direset, balasan aktual: ${replies.join(' | ')}`,
  );
  assert.deepStrictEqual(members.map((member) => member.lim), [20, 20],
    'kedua member yang tersimpan sebagai LID harus ikut direset');
  assert.strictEqual(queries.length, 1, 'reset grup harus menjalankan satu UPDATE terukur');

  console.log('✅ resetlimit mereset member grup LID tanpa memerlukan pemetaan nomor');
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
