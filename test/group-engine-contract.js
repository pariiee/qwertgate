'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const wa = fs.readFileSync(path.join(root, 'engine/whatsappEngine.js'), 'utf8');
const tg = fs.readFileSync(path.join(root, 'engine/telegramEngine.js'), 'utf8');
const dc = fs.readFileSync(path.join(root, 'engine/discordEngine.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

assert.ok(/groupDirectory/.test(wa) && /syncOnConnect/.test(wa), 'WA reconnect harus sinkron live groups');
assert.ok(/client\.on\(['"]group['"]/.test(wa) && /scheduleSync/.test(wa), 'WA group event harus memicu sinkronisasi');
assert.ok(/botIdentities\.set/.test(wa), 'WA harus mencatat identitas live');

assert.ok(/groupDirectory/.test(tg) && /syncOnConnect/.test(tg), 'Telegram reconnect harus sinkron live groups');
assert.ok(/\.on\(['"]my_chat_member['"]/.test(tg), 'Telegram my_chat_member harus terdaftar');
assert.ok(/\.on\(['"]chat_join_request['"]/.test(tg), 'Telegram chat_join_request harus terdaftar');
assert.ok(/activeBots\.set[\s\S]*?\bme\b/.test(tg) || /activeBots\.get\(botId\)\.me\s*=\s*me/.test(tg), 'client Telegram harus menyimpan identitas me');
assert.ok(/tgActiveGroups/.test(tg) && /module\.exports[\s\S]*tgActiveGroups/.test(tg), 'kandidat grup Telegram harus tersedia untuk live directory');

assert.ok(/groupDirectory/.test(dc) && /syncOnConnect/.test(dc), 'Discord reconnect harus sinkron live groups');
assert.ok(/guildCreate/.test(dc) && /guildDelete/.test(dc) && /scheduleSync/.test(dc), 'Discord join/leave harus memicu sinkronisasi');
assert.ok(/module\.exports[\s\S]*activeDiscordBots/.test(dc), 'client Discord harus tersedia untuk controller');
assert.ok(/setWsBroadcastGroup/.test(server), 'server harus menghubungkan groupDirectory ke WebSocket');

console.log('✅ engine group contract: reconnect, membership, identity, dan WebSocket');
