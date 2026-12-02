'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

class El {
  constructor(id) {
    this.id = id; this.textContent = ''; this.innerHTML = ''; this.value = ''; this.className = '';
    this.style = {}; this.dataset = {}; this.disabled = false; this.scrollTop = 0; this.defaultValue = '';
    this.attrs = {}; this.title = ''; this.placeholder = ''; this.href = '';
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  addEventListener() {}
  contains() { return false; }
}
const elements = new Map();
const document = {
  title: '', hidden: false, activeElement: null,
  body: new El('body'),
  getElementById(id) { if (!elements.has(id)) elements.set(id, new El(id)); return elements.get(id); },
  querySelectorAll() { return []; },
  addEventListener() {},
};
const intervals = [];
const context = {
  console, document,
  location: { pathname: '/ruang/1', protocol: 'https:', host: 'test.local' },
  navigator: {},
  setInterval(fn) { intervals.push(fn); return intervals.length; },
  clearInterval() {},
  setTimeout() { return { unref() {} }; },
  clearTimeout() {},
  WebSocket: class { constructor() {} send() {} close() {} },
  uiToast() {}, uiConfirm: async () => true,
};
context.window = context;
context.window.addEventListener = () => {};
context.fetch = async url => {
  const payload = await context.__respond(url);
  return { ok: true, status: 200, json: async () => payload };
};
vm.createContext(context);

const oldBot = { platform: 'whatsapp', bot_name: 'Lama', bot_number: '6281111111111', status: 'connected', is_running: true };
context.__respond = async url => {
  if (url === '/api/bots/1') return { ok: true, bot: oldBot };
  if (url.includes('/groups')) return { ok: true, groups: [] };
  throw new Error('URL tidak dikenal: ' + url);
};
vm.runInContext(fs.readFileSync(require('path').join(__dirname, '../public/js/grup.js'), 'utf8'), context);

const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };

(async () => {
  await flush();
  assert.ok(intervals.length >= 1, 'polling bot harus terdaftar');
  const first = defer(), second = defer();
  const queue = [first.promise, second.promise];
  context.__respond = async url => {
    if (url === '/api/bots/1') {
      const out = await queue.shift();
      return out;
    }
    if (url.includes('/groups')) return { ok: true, groups: [] };
    throw new Error('URL tidak dikenal: ' + url);
  };

  const slowOld = intervals[0]();
  const fastNew = intervals[0]();
  second.resolve({ ok: true, bot: { platform: 'telegram', bot_name: 'Baru', bot_username: 'new_tg', bot_number: 'old_tg', status: 'connected', is_running: true } });
  await fastNew;
  await flush();
  first.resolve({ ok: true, bot: oldBot });
  await slowOld;
  await flush();

  assert.match(document.getElementById('hdr-status').textContent, /Baru/);
  assert.match(document.getElementById('hdr-status').textContent, /new_tg/);
  assert.doesNotMatch(document.getElementById('hdr-status').textContent, /6281111111111/);
  assert.match(document.getElementById('plat-chip').textContent, /Telegram/);
  assert.strictEqual(document.getElementById('st-nomor').textContent, '@new_tg');

  context.__respond = async url => {
    if (url === '/api/bots/1') return { ok: true, bot: { platform: 'telegram', bot_name: 'Baru', bot_username: null, bot_number: null, status: 'disconnected', is_running: true } };
    return { ok: true, groups: [] };
  };
  await intervals[0]();
  await flush();
  assert.strictEqual(document.getElementById('st-nomor').textContent, '—', 'identitas null tidak boleh memakai akun lama');

  console.log('✅ group frontend VM: respons lama dibuang dan identitas live/null benar');
})().catch(error => {
  console.error(error.stack || error);
  process.exit(1);
});
