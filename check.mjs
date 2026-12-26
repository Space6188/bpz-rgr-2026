// Перевірка локальної навчальної мережі РГР. Потрібен вільний 127.0.0.1:3107.
// Виклик із каталогу РГР: node check.mjs
// З іншого каталогу: node check.mjs "/шлях/до/РГР"
// Запис результату: node check.mjs "/шлях/до/РГР" > rgr-results.json
// Перед першим запуском розпакованого коду встановіть залежності через npm ci.
// Інтерфейс збирати не потрібно. Зовнішні служби й облікові записи не потрібні.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const project = resolve(process.argv[2] || '.');
const info = JSON.parse(await readFile(resolve(project, 'package.json'), 'utf8'));
assert.equal(info.name, 'bpz-rgr', 'Вкажіть папку РГР, яка містить package.json.');
const { authority } = await import(pathToFileURL(resolve(project, 'backend/ca.js')).href);
const api = 'http://127.0.0.1:3107';
const text = 'Привіт із захищеного каналу!';
const nodes = ['A', 'B', 'C', 'D', 'E'];
const edges = ['A → B', 'B → C', 'B → D', 'D → E'];
const stages = ['ClientHello', 'ServerHello', 'Перевірка X.509', 'ClientKeyExchange',
  'Ключі сеансу', 'Finished', 'ApplicationData'];
const treeEdge = (a, b) => [a, b].sort().join(' → ');
const brief = ({ route, frames, maxBytes }) => ({ route, frames, maxBytes });

async function send(from, to, message = text) {
  const res = await fetch(api + '/api/message', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Origin: api },
    body: JSON.stringify({ from, to, message }),
  });
  assert.equal(res.status, 200);
  const { MTU, deliveries } = await res.json();
  assert.equal(MTU, 128);
  assert.equal(deliveries.length, to === 'all' ? nodes.length - 1 : 1);
  const reached = new Set([from]);
  for (const { route, frames, maxBytes, ack, ciphertext, trace } of deliveries) {
    const hops = route.split(' → ');
    assert.equal(new Set(hops).size, hops.length, 'У маршруті повторився вузол.');
    for (let i = 1; i < hops.length; i++) {
      assert.ok(edges.includes(treeEdge(hops[i - 1], hops[i])), 'Зв’язку немає на схемі.');
    }
    if (to === 'all') {
      assert.equal(hops.length, 2);
      assert.ok(reached.has(hops[0]) && !reached.has(hops[1]));
      reached.add(hops[1]);
    } else {
      assert.equal(hops[0], from);
      assert.equal(hops.at(-1), to);
    }
    assert.equal(ack, 'Отримано: ' + message);
    assert.equal(Buffer.from(ciphertext, 'base64url').length, Buffer.byteLength(message));
    assert.ok(Number.isInteger(frames) && frames > 0);
    assert.ok(Number.isInteger(maxBytes) && maxBytes > 0 && maxBytes <= MTU);
    assert.deepEqual(trace.map(([stage]) => stage), stages);
    assert.ok(trace[2][1].endsWith(' ' + hops.at(-1)));
  }
  if (to === 'all') assert.equal(reached.size, nodes.length);
  return deliveries;
}

async function test() {
  const pairs = [], broadcasts = [];
  let delivery, fromA;
  for (const from of nodes) {
    for (const to of nodes) {
      if (from === to) continue;
      const [result] = await send(from, to);
      pairs.push(brief(result));
      if (from === 'A' && to === 'E') delivery = result;
    }
    const list = (await send(from, 'all')).map(brief);
    broadcasts.push({ from, list });
    if (from === 'A') fromA = list;
  }
  assert.equal(delivery.route, 'A → B → D → E');
  assert.deepEqual(fromA.map(d => d.route), edges);
  const [repeat] = await send('A', 'E');
  assert.notEqual(delivery.ciphertext, repeat.ciphertext);
  const longMessage = 'Я'.repeat(240);
  const [long] = await send('A', 'E', longMessage);
  assert.ok(long.frames > delivery.frames);
  const ca = await authority();
  const { pem } = ca.issue('E');
  await ca.verify(pem, 'E');
  await assert.rejects(ca.verify(pem, 'B'), /CA відхилив/);
  const all = [...pairs, ...broadcasts.flatMap(b => b.list), repeat, long];
  return {
    status: 'PASS', timestampUTC: new Date().toISOString(), node: process.version,
    project: info.name, version: info.version, pointToPoint: pairs.length,
    broadcasts: broadcasts.length, broadcastDeliveries: broadcasts.reduce((n, b) => n + b.list.length, 0),
    mtuBytes: 128, largestFrameBytes: Math.max(...all.map(d => d.maxBytes)),
    message: text, payloadBytes: Buffer.byteLength(text), aToE: brief(delivery),
    aToAll: fromA, correctAcknowledgements: all.length,
    differentCiphertextOnRepeat: true, matchingCertificateAccepted: true, wrongPeerRejected: true,
    longMessage: { characters: longMessage.length, payloadBytes: Buffer.byteLength(longMessage), ...brief(long) },
  };
}

const server = spawn(process.execPath, ['backend/index.js'], {
  cwd: project, stdio: ['ignore', 'pipe', 'inherit'],
});
const stop = () => {
  if (server.pid && server.exitCode == null && server.signalCode == null) server.kill();
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const ended = once(server, 'close');
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Сервер не запустився за 30 секунд.')), 30000);
    server.once('error', reject);
    server.once('close', () => {
      clearTimeout(timer);
      reject(Error('Не вдалося запустити сервер. Перевірте залежності та порт 3107.'));
    });
    server.stdout.on('data', data => {
      if (data.toString().includes('РГР · ' + api)) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const result = await test();
  console.log(JSON.stringify(result, null, 2));
} finally {
  stop();
  await ended;
}
