'use strict';

/**
 * engine/store/local/index.js — susun LocalStore dari modul-modul operasi.
 *
 * Bentuk objek inilah kontrak `db.*` yang dipakai engine dan plugin.
 * RemoteStore (Tahap 1) harus punya nama operasi yang sama persis.
 */

const inti = require('./inti');
const rpg = require('./rpg');
const fitur = require('./fitur');
const werewolf = require('./werewolf');
const undercover = require('./undercover');

module.exports = {
  bot: inti.bot,
  user: inti.user,
  kuota: inti.kuota,
  stats: inti.stats,
  logs: inti.logs,
  groupSettings: inti.groupSettings,
  groupBan: inti.groupBan,
  joinRequests: inti.joinRequests,
  sewa: inti.sewa,
  sistem: inti.sistem,
  rpg,
  blacklist: fitur.blacklist,
  warn: fitur.warn,
  autoRespon: fitur.autoRespon,
  gudang: fitur.gudang,
  werewolf,
  undercover,
};
