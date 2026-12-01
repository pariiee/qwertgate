'use strict';

/**
 * engine/jid.js
 * Pusat urusan JID WhatsApp: LID <-> nomor telepon (PN), angka polos, cek tipe.
 *
 * Konvensi JID:
 *   LID = `...@lid`            -> id internal WhatsApp (bukan nomor)
 *   PN  = `...@s.whatsapp.net` -> nomor telepon asli
 *
 * Kenapa dipusatkan: satu user jangan muncul sebagai `...@lid` di satu log dan
 * `6287...` di log lain — kalau cuma sebagian command yang resolve, DB/state
 * jadi tidak sinkron. Semua plugin panggil dari sini.
 */

// Cache dua arah, diisi dari group metadata (murah) atau contact store (fallback).
const lidToPhoneCache = new Map(); // '123@lid'              -> '6281@s.whatsapp.net'
const phoneToLidCache = new Map(); // '6281@s.whatsapp.net'  -> '123@lid'

/** Ambil angka polosnya: '62812:5@s.whatsapp.net' -> '62812' */
const bare = (jid) => String(jid || '').split('@')[0].split(':')[0];

const isLid = (jid) => String(jid || '').endsWith('@lid');
const isPn  = (jid) => String(jid || '').endsWith('@s.whatsapp.net');
const isJlidUser = (jid) => isPn(jid) && /\d{6,}/.test(String(jid).split('@')[0].split(':')[0]);

/** '62812-3456' -> '628123456@s.whatsapp.net' */
const toPn  = (num) => `${String(num || '').replace(/\D/g, '')}@s.whatsapp.net`;
/** '62812-3456' -> '628123456@lid' */
const toLid = (num) => `${String(num || '').replace(/\D/g, '')}@lid`;

/**
 * Isi cache dari participants group metadata.
 * Bentuk yang diterima: { jid: '...@lid', phoneNumber: '6281' }
 */
function cacheLidFromMeta(participants) {
  for (const p of (participants || [])) {
    const lid = p?.jid;
    const pn  = p?.phoneNumber || p?.phone_number;
    if (!lid || !String(lid).endsWith('@lid') || !pn) continue;
    const phone = String(pn).replace(/\D/g, '');
    if (!phone) continue;
    lidToPhoneCache.set(String(lid), `${phone}@s.whatsapp.net`);
    phoneToLidCache.set(phone, String(lid));
  }
}

/**
 * engine lama kirim peserta grup sebagai OBJEK (`{ id, lid, phoneNumber }`), bukan
 * string. Dulu objek ini diteruskan apa adanya ke engine, jadi `@user` di
 * welcome/bye tampil `@[object Object]` dan cek `.banmember` nggak pernah kena.
 * Satu tempat normalisasi — semua pemakai event ikut sehat.
 * Sambil jalan, isi peta LID<->PN dari data yang udah nempel di objeknya.
 */
/**
 * Peserta grup -> daftar nomor (PN). Dipakai buat nyocokin sama tabel yang
 * kuncinya nomor (mis. rpg_members). LID dipetakan lewat cache; yang belum
 * ke-petakan dibuang, bukan ditebak.
 */
function participantPhones(participants) {
  const out = [];
  // participantJids() sekalian ngisi cache LID<->PN dari `phoneNumber` metadata.
  for (const jid of participantJids(participants)) {
    const s  = String(jid);
    const pn = s.endsWith('@s.whatsapp.net') ? s : lidToPn(s);
    if (isPn(pn)) out.push(pn);
  }
  return [...new Set(out)];
}

function participantJids(participants) {
  const objs = (participants || []).map((p) => {
    if (typeof p === 'string') return { id: p, jid: p };
    if (!p || typeof p !== 'object') return { id: '', jid: '' };
    // `cacheLidFromMeta` baca field `.jid` dan wajib bentuk LID.
    return { ...p, jid: isLid(p.lid) ? p.lid : (isLid(p.id) ? p.id : p.id || p.lid || p.jid) };
  });
  cacheLidFromMeta(objs);
  // `id` = bentuk yang dipakai grup (LID kalau grupnya mode LID) — itu yang
  // harus di-mention, bukan nomornya.
  return objs.map((p) => String(p.id || p.jid || '')).filter(Boolean);
}

/**
 * Isi cache dari key pesan masuk. INI SUMBER UTAMANYA, bukan metadata grup.
 * engine lama naruh PN-nya langsung di key (`participantAlt` / `remoteJidAlt`) dan
 * nyimpen mapping-nya sendiri ke session.db sebelum emit `messages.upsert`
 * (lib/Socket/messages-recv.js ~1277). Jadi pesan PERTAMA setelah restart udah
 * kebaca — nggak nunggu metadata grup, nggak ada network call.
 */
function cacheLidFromKey(key) {
  if (!key) return;
  for (const [a, b] of [[key.participantAlt, key.participant], [key.remoteJidAlt, key.remoteJid]]) {
    if (!a || !b || isLid(a) === isLid(b)) continue;
    const lid = isLid(a) ? String(a) : String(b);
    const pn  = isLid(a) ? String(b) : String(a);
    if (!isPn(pn)) continue;
    const norm = toPn(bare(pn)); // buang suffix device (`628xx:0@...`)
    lidToPhoneCache.set(lid, norm);
    phoneToLidCache.set(bare(norm), lid);
  }
}

// ─── LID -> nomor telepon ─────────────────────────────────────────────────────

/** Sync: pakai cache saja. Tidak ketemu -> balikin jid apa adanya. */
function lidToPn(jid) {
  if (!isLid(jid)) return jid;
  return lidToPhoneCache.get(String(jid)) || jid;
}

/** Simpan pasangan LID<->PN dua arah, dengan bentuk yang sudah dinormalkan. */
function simpanLidPn(lid, pn) {
  const l = String(lid);
  const p = toPn(bare(pn)); // buang suffix device (`628xx:0@...`)
  lidToPhoneCache.set(l, p);
  phoneToLidCache.set(bare(p), l);
  return p;
}

/** Async: cache dulu, lalu peta LID<->PN milik engine, terakhir buku kontak. */
async function lidToPnAsync(client, jid) {
  if (!isLid(jid)) return jid;
  const cached = lidToPn(jid);
  if (cached !== jid) return cached;

  // Sumber 1: peta LID milik engine (engine lama punya; adapter zapo masih stub).
  try {
    const raw = await client?.lid?.getPn?.(String(jid));
    if (raw && isPn(raw)) return simpanLidPn(jid, raw);
  } catch { /* nggak ada -> lanjut ke sumber berikutnya */ }

  // Sumber 2: buku kontak. INI YANG JALAN DI DM.
  // Di chat pribadi tidak ada metadata grup, jadi peta dari peserta grup kosong
  // — dan tanpa jalur ini pemilik bot tidak dikenali di DM (role jadi 'user',
  // command owner-only ditolak).
  try {
    const rec = await client?.stores?.contacts?.getByJid?.(String(jid));
    const pn  = rec?.phoneNumber || rec?.phoneJid || rec?.pn;
    if (pn && isPn(pn)) return simpanLidPn(jid, pn);
  } catch { /* nggak ada -> biarkan LID */ }

  return jid;
}

// ─── nomor telepon -> LID ─────────────────────────────────────────────────────

/** Sync: pakai cache saja. Tidak ketemu -> balikin jid apa adanya. */
function pnToLid(jid) {
  if (!jid) return jid;
  const key = isPn(jid) ? bare(jid) : String(jid).replace(/\D/g, '');
  if (!key) return jid;
  return phoneToLidCache.get(key) || jid;
}

/** Async: cache dulu, lalu peta LID<->PN punya engine lama sendiri (persist di session.db). */
async function pnToLidAsync(client, jid) {
  if (!jid) return jid;
  const cached = pnToLid(jid);
  if (cached !== jid) return cached;
  try {
    const lid = await client?.lid?.getLid?.(toPn(bare(jid)));
    if (lid && isLid(lid)) {
      phoneToLidCache.set(bare(jid), String(lid));
      lidToPhoneCache.set(String(lid), toPn(bare(jid)));
      return String(lid);
    }
  } catch { /* nggak ada -> biarkan apa adanya */ }
  return jid;
}

// ─── mentionedJid buat grup ───────────────────────────────────────────────────

/**
 * Di grup yang di-address pakai LID, peserta dikenali sebagai `...@lid` —
 * tag biru cuma nempel kalau `mentionedJid` ikut nyertain bentuk LID-nya.
 * Teksnya tetap `@<nomor>` (WA yang nampilin nomornya). Non-grup: apa adanya.
 */
function mentionsForChat(chatJid, list) {
  if (!Array.isArray(list) || !list.length) return list;
  if (!String(chatJid || '').endsWith('@g.us')) return list;
  const out = [...list];
  for (const jid of list) {
    const lid = pnToLid(jid);
    if (lid !== jid && !out.includes(lid)) out.push(lid);
  }
  return out;
}

/**
 * Ada JID bentuk LID yang belum ke-map ke nomor? Engine pakai ini buat mutusin
 * perlu baca metadata grup atau nggak. Peta normalnya udah keisi dari key pesan
 * (cacheLidFromKey), jadi metadata cuma jaring pengaman terakhir.
 */
function needsLidResolve({ sender, quotedSender, mentioned } = {}) {
  return [sender, quotedSender, ...(mentioned || [])].some((j) => isLid(j));
}

module.exports = {
  bare, isLid, isPn, isJlidUser, toPn, toLid,
  needsLidResolve,
  participantJids, participantPhones, cacheLidFromMeta, cacheLidFromKey,
  lidToPn, lidToPnAsync,
  pnToLid, pnToLidAsync,
  mentionsForChat,
};
