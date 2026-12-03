'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Kapasitas = require('../engine/kapasitas');

// sumber tiruan: ubah s.v per tes
function bikin({ n = 0, envMaks = Infinity } = {}) {
  const s = { v: { rssMB: 100, tersediaMB: 4000, loopP95Ms: 5, loadPerCore: 0.1 } };
  const bot = { n };
  const k = new Kapasitas({ botAktif: () => bot.n, envMaks, sumber: () => s.v, fileState: null });
  return { k, s, bot };
}
const tick = (k, kali = 1) => { for (let i = 0; i < kali; i++) k.hitung(true); };

test('RAM jadi pembatas: slot = (tersedia - cadangan) / perBot', () => {
  const { k, s } = bikin();
  s.v.tersediaMB = 2000;            // cadangan 900 -> sisa 1100, perBot awal 120 -> 9
  tick(k);
  assert.strictEqual(k.snap.pembatas, 'ram');
  assert.strictEqual(k.snap.slot, 9);
});

test('env (MAX_RUNNING_BOTS) menang kalau lebih kecil', () => {
  const { k, bot } = bikin({ n: 4, envMaks: 10 });
  bot.n = 4;
  tick(k);
  assert.strictEqual(k.snap.pembatas, 'env');
  assert.strictEqual(k.snap.slot, 6);
});

test('event loop lambat -> slot 0 dan pembatas cpu', () => {
  const { k, s, bot } = bikin({ n: 10 });
  s.v.loopP95Ms = 150;              // di atas batas 100 ms
  bot.n = 10;
  tick(k, 30);                      // biarkan EWMA mengejar
  assert.strictEqual(k.snap.slot, 0);
  assert.strictEqual(k.snap.pembatas, 'cpu');
});

test('turun cepat, naik pelan', () => {
  const { k, s } = bikin();
  s.v.tersediaMB = 5000; tick(k, 20);
  const tinggi = k.snap.slot;
  s.v.tersediaMB = 1200; tick(k, 1);
  const turun = k.snap.slot;
  assert.ok(turun < tinggi, 'harus langsung turun');
  s.v.tersediaMB = 5000; tick(k, 1);
  assert.ok(k.snap.slot <= turun + 1, 'naik tidak boleh langsung loncat');
  tick(k, 40);
  assert.ok(k.snap.slot > turun, 'akhirnya naik lagi setelah stabil');
});

test('pesan() atomik: slot sisa 1 hanya lolos sekali', () => {
  const { k, s } = bikin();
  s.v.tersediaMB = 900 + 120 + 10;  // tepat 1 slot
  tick(k, 6);
  assert.strictEqual(k.snap.slot, 1);
  assert.strictEqual(k.pesan(), true);
  assert.strictEqual(k.pesan(), false);
  k.selesai();                      // bot pertama selesai start
  assert.strictEqual(k.sedangStart, 0);
});

test('biaya per bot dipelajari dari RSS dan dijepit 60-200', () => {
  const { k, s, bot } = bikin({ n: 0 });
  s.v.rssMB = 90; tick(k, 20);                         // kalibrasi baseline saat 0 bot
  bot.n = 10; s.v.rssMB = 90 + 10 * 150;               // 150 MB/bot
  tick(k, 60);
  assert.ok(k.snap.perBotMB >= 140 && k.snap.perBotMB <= 160, 'perBot ~150, dapat ' + k.snap.perBotMB);
  s.v.rssMB = 90 + 10 * 500; tick(k, 80);              // tidak masuk akal -> dijepit
  assert.strictEqual(k.snap.perBotMB, 200);
});

test('tidak belajar saat ada bot sedang start', () => {
  const { k, s, bot } = bikin({ n: 5 });
  bot.n = 5; s.v.rssMB = 5000; tick(k, 5);
  const sebelum = k.perBotMB;
  k.sedangStart = 1;
  s.v.rssMB = 9000; tick(k, 20);
  assert.strictEqual(k.perBotMB, sebelum);
});
