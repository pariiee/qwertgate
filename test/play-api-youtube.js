'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const childProcess = require('child_process');
const Module = require('module');

const videoGagal = `TESTGAGAL${process.pid}`;
const videoGagalUrl = `https://www.youtube.com/watch?v=${videoGagal}`;
const videoId = `TESTPLAY${process.pid}`;
const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
const fixture = path.join(os.tmpdir(), `play-api-${process.pid}.mp4`);
const cacheAudio = path.resolve(__dirname, '../data/audio_cache', `${videoId}.mp3`);
const cacheMeta = path.resolve(__dirname, '../data/audio_cache', `${videoId}.json`);
const calls = [];

function buatFixture() {
  const r = childProcess.spawnSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '1', '-c:v', 'libx264', '-c:a', 'aac', fixture,
  ], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `fixture MP4 harus bisa dibuat: ${r.stderr}`);
}

function fakeYtDlp(argv) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  process.nextTick(() => {
    if (argv.includes('-J')) {
      child.stdout.emit('data', JSON.stringify({
        entries: [
          { id: videoGagal, title: 'TULUS - Teh Hijau (Official Lyric Video)', uploader: 'Tulus', duration: 211, is_live: false },
          { id: videoId, title: 'TULUS - Teh Hijau (Official Lyric Video)', uploader: 'Tulus', duration: 211, is_live: false },
        ],
      }));
      child.emit('close', 0);
    } else {
      child.stderr.emit('data', 'Sign in to confirm you are not a bot');
      child.emit('close', 1);
    }
  });
  return child;
}

const axios = {
  async get(url, options = {}) {
    calls.push(url);
    if (url.includes('/api/search/yts')) {
      return { status: 200, data: { success: true, results: { items: [
        { videoId: videoGagal, judul: 'TULUS - Teh Hijau (Official Lyric Video)', url: videoGagalUrl,
          durasi: '3:31', isLive: false, channel: 'Tulus', views: 124077635 },
        { videoId, judul: 'TULUS - Teh Hijau (Official Lyric Video)', url: videoUrl,
          durasi: '3:31', isLive: false, channel: 'Tulus', views: 124077635 },
      ] } } };
    }
    if (url.includes('/api/download/youtube')) {
      if (options.params?.url === videoGagalUrl) {
        return { status: 500, data: { success: false, message: 'Video memerlukan login atau memiliki batasan usia.' } };
      }
      return { status: 200, data: { success: true, results: {
        title: 'TULUS - Teh Hijau (Official Lyric Video)', channel: 'Tulus', duration_str: '3:31',
        videos: [{ quality: '360p', format: 'mp4', has_audio: true, url: 'https://converter.example/video.mp4' }],
        audios: [],
      } } };
    }
    if (url.includes('/api/download/ytfile')) {
      return { status: 200, data: fs.readFileSync(fixture) };
    }
    if (url.includes('/api/download/ytmp3')) {
      const error = new Error('Request failed with status code 500');
      error.response = { status: 500, data: { message: 'Video memerlukan login atau memiliki batasan usia.' } };
      throw error;
    }
    throw new Error(`URL API tidak diduga: ${url}`);
  },
};

function loadHandler() {
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (parent?.filename?.endsWith('/plugins/whatsapp/04-tools.js')) {
      const stubs = {
        axios,
        'yt-search': async () => ({ videos: [{ videoId, url: videoUrl, title: 'Teh Hijau', seconds: 211, timestamp: '3:31' }] }),
        '../../config/mess': { reactLoading: '⏳', reactSuccess: '✅', reactError: '❌', error: 'error' },
        '../../engine/thumbnail': { genThumbnail: async () => null, jpegkan: async (x) => x },
        '../../engine/sticker': { addStickerExif: async (x) => x, videoKeStickerWebp: async (x) => x },
        '../../engine/api': { uploadInfo() {}, upload() {}, apiGet() {}, url: '', auth: {} },
        '../../engine/normalVideo': { normalVideo: async (x) => x },
        '../../engine/sekaliLihat': {},
        '../../engine/tiktok': { ambilTikTokCadangan() {}, adaMediaTikTok() {} },
      };
      if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const handler = require('../plugins/whatsapp/04-tools');
  return { handler, restore: () => { Module._load = originalLoad; } };
}

(async () => {
  buatFixture();
  process.env.BASE_API = 'https://yapari.web.id/';
  process.env.KEY_API = 'test-key';
  const originalSpawn = childProcess.spawn;
  childProcess.spawn = function (command, argv, ...rest) {
    if (command === 'yt-dlp') return fakeYtDlp(argv);
    return originalSpawn.call(this, command, argv, ...rest);
  };

  let restoreModules = () => {};
  try {
    const loaded = loadHandler();
    restoreModules = loaded.restore;
    const handler = loaded.handler;
    const sent = [];
    const replies = [];
    const handled = await handler({
      isCmd: true, command: 'play', args: ['teh', 'hijau'],
      botData: { id: 4, prefix: '.' },
      jid: '120363000000000000@g.us', sender: '628111@s.whatsapp.net',
      msg: { message: { conversation: '.play teh hijau' } },
      reply: async (text) => replies.push(text), react: async () => {},
      client: { message: { send: async (jid, content) => sent.push({ jid, content }) } },
    });

    assert.strictEqual(handled, true);
    assert.ok(sent[0]?.content?.media?.length > 1000,
      `audio harus terkirim; balasan aktual: ${replies.join(' | ')}`);
    assert.strictEqual(sent[0].content.mimetype, 'audio/mpeg', 'MP4 dari API harus dikonversi menjadi MP3');
    assert.ok(!sent[0].content.media.equals(fs.readFileSync(fixture)), 'file terkirim bukan MP4 mentah');
    assert.ok(calls.some((url) => url.includes('/api/search/yts')), 'pencarian harus memakai API yts');
    assert.ok(calls.some((url) => url.includes('/api/download/youtube')), 'download harus memakai API youtube');
    assert.strictEqual(calls.filter((url) => url.includes('/api/download/youtube')).length, 2,
      'kandidat kedua harus dicoba setelah kandidat pertama ditolak');
    assert.ok(!calls.some((url) => url.includes('/api/download/ytmp3')), 'jalur ytmp3 yang gagal tidak boleh dipakai lagi');
    assert.ok(replies.some((text) => text.includes('Teh Hijau')), 'judul lagu harus muncul di balasan');
    console.log('✅ .play memakai API yts + youtube + ytfile dan mengirim MP3 saat yt-dlp diblokir');
  } finally {
    restoreModules();
    childProcess.spawn = originalSpawn;
    for (const file of [fixture, cacheAudio, cacheMeta]) {
      try { fs.unlinkSync(file); } catch {}
    }
  }
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
