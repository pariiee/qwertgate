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

    for (const participantJid of participants) {
      const mention = participantJid.split('@')[0];

      if (action === 'add' && settings.welcome_msg) {
        const teks = settings.welcome_msg
          .replace(/@user/g, `@${mention}`)
          .replace(/@subject/g, groupName)
          .replace(/@desc/g, groupDesc);
        await client.message.send(jid, teks, { mentions: [participantJid] });
      }

      if (action === 'remove' && settings.bye_msg) {
        const teks = settings.bye_msg
          .replace(/@user/g, `@${mention}`)
          .replace(/@subject/g, groupName);
        await client.message.send(jid, teks, { mentions: [participantJid] });
      }
    }
  } catch (e) {
    console.error(`[Bot ${botId}] welcome/bye error: ${e.message}`);
  }
}

module.exports = { tangani };
