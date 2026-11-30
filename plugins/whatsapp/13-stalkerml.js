'use strict';

/**
 * plugins/whatsapp/13-stalkerml.js
 * Command:  .ml, .stalkml, .mlstalk
 * Fitur:    Stalker profil Mobile Legends via API stalker/ml
 *           (BASE_API dari .env — key X-API-Key: KEY_API).
 * Format:   .ml <id>(zone)   atau   .ml <id> <zone>
 */

const { rapikanError } = require('../../engine/pesanError');
const mess = require('../../config/mess');

// API mengembalikan URL tmpfiles. Kadang URL itu halaman HTML, bukan berkas
// gambarnya — ambil URL PNG asli dari tag <img>, lalu validasi magic bytes
// supaya bot tidak mengirim HTML sebagai foto.
async function unduhPosterMl(axios, url) {
  const ambil = async (u) => Buffer.from((await axios.get(u, {
    responseType: 'arraybuffer', timeout: 20000,
  })).data);
  let buf = await ambil(url);
  if (buf.slice(0, 15).toString('utf8').toLowerCase().includes('<!doctype')) {
    const html = buf.toString('utf8');
    const m = html.match(/src="(https:\/\/tmpfiles\.org\/dl\/[^"]+\.(?:png|jpe?g|webp))"/i);
    if (!m) throw new Error('URL poster asli tidak ditemukan');
    buf = await ambil(m[1]);
  }
  const isPng  = buf.length > 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG';
  const isJpg  = buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8;
  const isWebp = buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  if (!isPng && !isJpg && !isWebp) throw new Error('Poster bukan gambar valid');
  return { buf, mimetype: isPng ? 'image/png' : isJpg ? 'image/jpeg' : 'image/webp' };
}

module.exports = async function stalkerMlHandler(ctx) {
  const { command, args, jid, client, reply, react, botData } = ctx;
  const p = botData.prefix ?? '.';

  if (!['ml', 'stalkml', 'mlstalk'].includes(command)) return false;

  const raw = args.join(' ').trim();
  if (!raw) {
    await reply(`Penggunaan: ${p}ml <id>(zone)\nContoh: ${p}ml 774592797(12084)`);
    return true;
  }

  // Terima dua bentuk: "774592797(12084)" atau "774592797 12084"
  const m = raw.match(/(\d+)\s*(?:\(\s*(\d+)\s*\)|\s+(\d+))?/);
  if (!m) {
    await reply(`❌ Format salah. Contoh: ${p}ml 774592797(12084)`);
    return true;
  }
  const id   = m[1];
  const zone = m[2] || m[3] || '';
  if (!zone) {
    await reply(`❌ Zone ID wajib. Contoh: ${p}ml 774592797(12084)`);
    return true;
  }

  try {
    await react(mess.reactLoading);
    const axios = require('axios');
    const { data } = await axios.get(`${process.env.BASE_API}api/stalker/ml`, {
      params: { id: `${id}(${zone})`, card: true },
      headers: { 'X-API-Key': process.env.KEY_API },
      timeout: 25000,
    });
    const r = data?.result;
    const prof = r?.profile;
    if (!prof) throw new Error('ID/Zone tidak ditemukan');

    const st  = r?.stats || {};
    const sk  = r?.skins || {};
    const rank = prof.rank || {};
    const hiRank = prof.highestRank || {};
    const col = sk.collectorTier || {};

    let text = `🎮 *MLBB Stalker*\n\n`;
    text += `👤 *Nickname:* ${typeof prof.nameDisplay === 'string' ? prof.nameDisplay : (prof.name || '-')}\n`;
    text += `🆔 *ID:* ${id} (${zone})\n`;
    text += `⚡ *Level:* ${prof.level ?? '-'}${prof.celestialLevel ? ` ⭐ Celestial ${prof.celestialLevel}` : ''}\n`;
    text += `🏆 *Rank:* ${rank.fullName || '-'} (${prof.rankPoints ?? 0} pts)\n`;
    text += `📈 *Tertinggi:* ${hiRank.fullName || '-'}\n`;
    text += `🧩 *Kolektor:* ${col.fullName || '-'}\n`;
    text += `⚔️ *Match:* ${(st.totalMatches ?? prof.totalMatches ?? 0).toLocaleString('id-ID')}  •  WR ${st.winRate ?? '-'}%\n`;
    text += `🏅 *MVP:* ${(st.totalMvp ?? 0).toLocaleString('id-ID')}  •  Penta: ${(st.kills?.penta ?? 0).toLocaleString('id-ID')}\n`;
    text += `❤️ *Likes:* ${(prof.likes ?? 0).toLocaleString('id-ID')}  •  👥 Follower: ${(prof.followers ?? 0).toLocaleString('id-ID')}\n`;
    if (prof.accountAge?.text) text += `📅 *Umur akun:* ${prof.accountAge.text}\n`;
    if (prof.lastLoginAtWib) text += `🕐 *Login terakhir:* ${prof.lastLoginAtWib}\n`;
    if (prof.signature) text += `✍️ *Bio:* ${String(prof.signature).slice(0, 80)}\n`;

    // Kirim teks DULUAN: API card=true sendiri ±6 dtk; jangan bikin user
    // menunggu download poster beberapa detik lagi tanpa output apa pun.
    await reply(text.trim());

    // Poster menyusul sebagai pesan terpisah. Dikonversi ke JPEG karena PNG
    // dari API bisa ~4,8MB — jauh lebih lambat diunduh dan diunggah ke WA.
    const poster = r?.poster;
    if (poster) {
      try {
        let { buf, mimetype } = await unduhPosterMl(axios, poster);
        try {
          buf = await require('sharp')(buf).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
          mimetype = 'image/jpeg';
        } catch (e) {
          console.warn('[ML] kompres poster gagal, kirim ukuran asli:', e.message);
        }
        // zapo hanya membuat thumbnail kalau processor-nya dikonfigurasi; di
        // deploy ini tidak ada, jadi sediakan sendiri agar WA langsung punya
        // preview (bukan kotak kosong yang baru kelihatan setelah dibuka).
        const meta = await require('sharp')(buf).metadata();
        const jpegThumbnail = await require('sharp')(buf)
          .resize(100, 100, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 70 }).toBuffer();
        await client.message.send(jid, {
          type: 'image',
          media: buf,
          mimetype,
          width: meta.width,
          height: meta.height,
          jpegThumbnail,
          caption: `🎮 *MLBB Stalker* — ${typeof prof.nameDisplay === 'string' ? prof.nameDisplay : (prof.name || '-')}`,
        });
      } catch (e) {
        // Data teks sudah terkirim; poster opsional, jangan duplikat teks/error.
        console.warn('[ML] poster gagal dikirim:', e?.message || e);
      }
    }
    await react(mess.reactSuccess);
  } catch (e) {
    console.error('[ML] gagal:', e?.stack || e?.message || e);
    await react(mess.reactError);
    await reply(`${mess.error}\n${rapikanError(e)}`);
  }
  return true;
};

module.exports.limitedCmds = new Set();
