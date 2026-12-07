'use strict';

/**
 * engine/participan.js — welcome / bye / autoacc untuk event
 * `group_participants` dari WhatsApp.
 *
 * Isi fungsi ini dipindahkan apa adanya dari listener inline di
 * `engine/whatsappEngine.js` pada Tahap 0e (pembuktian A.2). Tujuannya supaya
 * jalur tulis ini bisa diuji terpisah tanpa menyalakan koneksi WhatsApp.
 * Urutan dan perilakunya identik dengan versi lama.
 */

const { db } = require('./store');

async function tangani({ botId, client, event, logBot }) {
  try {
    const { jid, participants, action } = event;
    if (!jid || !participants?.length) return;
    if (!['add', 'remove', 'request'].includes(action)) return;

    const settings = await db.groupSettings.get(botId, jid);

    // ── Autoacc — approve join request ─────────────────────────────────────
    if (settings?.autoacc && action === 'request') {
      try {
        await client.group.approveMembershipRequests(jid, participants);
        if (logBot) await logBot(botId, 'info', `Autoacc: ${participants.length} request join disetujui di ${jid}`);
      } catch (e) {
        console.error(`[Bot ${botId}] Autoacc error: ${e.message}`);
      }
      return;
    }

    if (!settings) return;

    let meta = null;
    try { meta = await client.group.queryGroupMetadata(jid); } catch {}
    const groupName = meta?.subject || jid.split('@')[0];
    const groupDesc = meta?.desc || '';

    // Yang menentukan = saklar panel (welcome_on / bye_on), bukan ada tidaknya
    // teks. Dulu handler cuma cek teks: user yang menyalakan saklar di panel
    // tapi belum pernah `setwelcome` tidak dapat sambutan sama sekali.
    const nyala = (v) => (v === undefined || v === null ? true : Number(v) !== 0);
    let prefix = '.';
    try { prefix = (await db.bot.ringkas(botId))?.prefix || '.'; } catch { /* pakai default */ }

    const teksWelcome = String(settings.welcome_msg || '').trim()
      || `👋 Selamat datang @user di *@subject*!\n\nSemoga betah. Ketik *${prefix}menu* untuk lihat fitur.`;
    const teksBye = String(settings.bye_msg || '').trim()
      || '👋 @user telah keluar dari *@subject*.\n\nSemoga sukses di luar sana.';

    // Panel menulis variabel @nama / @grup / @nomor (lihat hint di dashboard),
    // sedangkan handler lama cuma mengenal @user / @subject / @desc. Dua-duanya
    // diterima supaya teks yang sudah pernah disimpan tetap jalan.
    const nomorDari = (x) => String(x || '').split('@')[0].split(':')[0];
    const isiTeks = (mentah, peserta) => String(mentah)
      .replace(/@(user|nama)\b/gi, `@${nomorDari(peserta)}`)
      .replace(/@(subject|grup|group)\b/gi, groupName)
      .replace(/@nomor\b/gi, nomorDari(peserta))
      .replace(/@desc\b/gi, groupDesc);

    for (const participantJid of participants) {
      const mention = nomorDari(participantJid);
      const tag = String(participantJid).includes('@') ? String(participantJid) : `${participantJid}@s.whatsapp.net`;

      if (action === 'add' && nyala(settings.welcome_on)) {
        const teks = isiTeks(teksWelcome, participantJid);
        await client.message.send(jid, teks, { mentions: [tag] });
        if (logBot) await logBot(botId, 'info', `Welcome: ${mention} masuk ${groupName}`);
      }

      if (action === 'remove' && nyala(settings.bye_on)) {
        const teks = isiTeks(teksBye, participantJid);
        await client.message.send(jid, teks, { mentions: [tag] });
        if (logBot) await logBot(botId, 'info', `Bye: ${mention} keluar ${groupName}`);
      }
    }
  } catch (e) {
    console.error(`[Bot ${botId}] welcome/bye error: ${e.message}`);
  }
}

module.exports = { tangani };
