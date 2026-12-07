'use strict';

/**
 * engine/hadiah.js
 * Hadiah kemenangan game grup (Werewolf & Undercover).
 *
 *   money  → selalu
 *   xp     → selalu (naik level berantai, rumus sama dengan 03-fun-rpg.js)
 *   energi → kadang-kadang
 *
 * Hanya member terdaftar (`rpg_members.registered = 1`) yang dapat hadiah —
 * sama seperti hadiah game kuis di 00-game.js.
 */

const { lidToPn, pnToLid } = require('./jid');

const PELUANG_ENERGI = 0.35;
const RENTANG = {
  money: [300, 600],
  xp: [100, 200],
  energi: [10, 20],
};

const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

/** Ambang XP satu level — samakan dengan plugins/whatsapp/03-fun-rpg.js. */
function xpForLevel(level) {
  return level <= 0 ? 1 : level * 100;
}

/** xp + gain dengan naik level berantai (calcXpLevel di 03-fun-rpg.js). */
function calcXpLevel(xp, level, gain) {
  xp = (Number(xp) || 0) + gain;
  level = Number(level) || 1;
  let naik = 0;
  while (xp >= xpForLevel(level)) {
    xp -= xpForLevel(level);
    level++;
    naik++;
  }
  return { xp, level, naik };
}

/** Bentuk JID lain yang mungkin dipakai baris rpg (LID ↔ nomor). */
function kandidatJid(jid) {
  const out = [String(jid)];
  for (const ubah of [lidToPn, pnToLid]) {
    try {
      const lain = ubah(String(jid));
      if (lain && !out.includes(lain)) out.push(lain);
    } catch { /* tidak ada padanannya */ }
  }
  return out;
}

/**
 * Beri hadiah ke pemain yang menang.
 * @param {object} db     db engine (punya `db.rpg`)
 * @param {number} botId  id bot
 * @param {string[]} jids jid pemain sisi pemenang
 * @returns [{ jid, jidRpg, money, xp, level, naik, energi }]
 */
async function bagiHadiah(db, botId, jids) {
  const hasil = [];
  if (!db || !db.rpg) return hasil;

  const sudah = new Set();
  for (const jid of jids || []) {
    const asal = String(jid);
    if (!asal || sudah.has(asal)) continue;

    try {
      let row = null;
      let jidRpg = null;
      for (const k of kandidatJid(asal)) {
        const r = await db.rpg.find(botId, k);
        if (r) { row = r; jidRpg = k; break; }
      }
      if (!row || Number(row.registered) !== 1) continue;   // bukan member terdaftar

      sudah.add(asal);
      const money = randInt(...RENTANG.money);
      const gain = randInt(...RENTANG.xp);
      const { xp, level, naik } = calcXpLevel(row.xp, row.level, gain);

      await db.rpg.ubah(botId, jidRpg, { xp, level });
      await db.rpg.tambah(botId, jidRpg, { money });

      let energi = 0;
      if (Math.random() < PELUANG_ENERGI) {
        energi = randInt(...RENTANG.energi);
        await db.rpg.tambah(botId, jidRpg, { energi });
      }

      hasil.push({ jid: asal, jidRpg, money, xp: gain, level, naik, energi });
    } catch { /* hadiah tidak boleh menggagalkan penutupan game */ }
  }
  return hasil;
}

/**
 * Teks pengumuman hadiah. '' kalau tidak ada yang dapat.
 * @param {object} petaNama { jid: namaPemain }
 */
function teksHadiah(hasil, petaNama = {}) {
  if (!hasil || !hasil.length) return '';
  const baris = hasil.map((h) => {
    const nama = petaNama[h.jid] || ('@' + String(h.jid).split('@')[0]);
    const energi = h.energi ? ` · ⚡ +${h.energi} energi` : '';
    const naik = h.naik ? ` _(naik ke level ${h.level})_` : '';
    return `• *${nama}* — +${h.money} money · +${h.xp} XP${energi}${naik}`;
  }).join('\n');
  return `💰 *Hadiah buat yang menang*\n${baris}`;
}

module.exports = { bagiHadiah, teksHadiah, xpForLevel, calcXpLevel, RENTANG, PELUANG_ENERGI };
