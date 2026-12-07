'use strict';

/**
 * engine/gameStore.js
 * Kunci game per grup — satu source of truth untuk semua game.
 * Aturan: 1 grup = 1 game aktif, apa pun jenisnya.
 *
 *   store   sesi game kuis di memori (dipakai plugins/whatsapp/00-game.js)
 *   dbLock  kunci game yang datanya di DB (Undercover, Werewolf). Sengaja
 *           dipisah: `.nyerah` cuma membersihkan sesi kuis, jadi kunci game
 *           DB yang masih jalan tidak ikut terlepas.
 *
 * key: jid  ->  nilai: data sesi (kuis) atau { game, botId } (game DB)
 */

const store = new Map();
const dbLock = new Map();

module.exports = {
  has:    (jid) => store.has(jid) || dbLock.has(jid),
  get:    (jid) => store.get(jid) || dbLock.get(jid),
  set:    (jid, data) => store.set(jid, data),
  delete: (jid) => store.delete(jid),
  // Cek apakah ada game aktif, return nama game atau null
  activeGame: (jid) => (store.has(jid) ? store.get(jid).game : null) || (dbLock.get(jid)?.game ?? null),

  /** Pasang kunci game ber-DB (Undercover / Werewolf). */
  kunciDb(jid, game, botId) {
    const isi = dbLock.get(jid);
    if (isi && isi.botId !== botId) return;   // grup sudah dikunci bot lain
    dbLock.set(jid, { game, botId });
  },

  /** Lepas kunci game ber-DB. Tanpa `game`/`botId` = lepas apa pun. */
  bukaDb(jid, game, botId) {
    const isi = dbLock.get(jid);
    if (!isi) return;
    if (botId !== undefined && isi.botId !== botId) return;
    if (game && isi.game !== game) return;
    dbLock.delete(jid);
  },

  daftarKunciDb: () => [...dbLock.entries()],
  dbBacked: (jid) => dbLock.has(jid),
};
