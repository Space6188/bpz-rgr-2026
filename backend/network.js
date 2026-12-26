import net from 'node:net';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { clientSide, serverSide } from './handshake.js';

const links = { A: ['B'], B: ['A', 'C', 'D'], C: ['B'], D: ['B', 'E'], E: ['D'] };
export const nodes = Object.keys(links);
export const mtu = 128;
const payloadBytes = 3 * Math.floor((mtu - 2) / 4); // Маркер і перенос рядка займають 2 байти.
const frameDelay = 2;
const maxRecord = 4096;

function lines(socket) {
  return createInterface({ input: socket, crlfDelay: Infinity })[Symbol.asyncIterator]();
}

function frameLength(line) {
  const bytes = Buffer.byteLength(line) + 1;
  if (bytes > mtu) throw new Error('Кадр перевищує MTU');
  return bytes;
}

function channel(socket, input, stats) {
  function countFrame(line) {
    const bytes = frameLength(line);
    if (stats) {
      stats.frames += 1;
      stats.maxBytes = Math.max(stats.maxBytes, bytes);
    }
  }

  return {
    async send(type, data) {
      const record = Buffer.from(JSON.stringify({ type, data }));
      for (let start = 0; start < record.length; start += payloadBytes) {
        const end = start + payloadBytes;
        const marker = end >= record.length ? '.' : '+';
        const line = marker + record.subarray(start, end).toString('base64');
        countFrame(line);
        socket.write(line + '\n');
        await delay(frameDelay);
      }
    },
    async receive(type) {
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value: line } = await input.next();
        if (done) throw new Error('Канал закрито');
        countFrame(line);
        if (line[0] !== '+' && line[0] !== '.') throw new Error('Некоректний кадр');
        const chunk = Buffer.from(line.slice(1), 'base64');
        size += chunk.length;
        if (size > maxRecord) throw new Error('Запис надто великий');
        chunks.push(chunk);
        if (line[0] === '.') {
          const record = JSON.parse(Buffer.concat(chunks));
          if (record.type !== type) throw new Error('Неочікуваний тип повідомлення');
          return record.data;
        }
      }
    },
  };
}

function pathsFrom(source) {
  const routes = new Map([[source, [source]]]);
  for (const [peer, path] of routes) {
    for (const next of links[peer]) {
      if (!routes.has(next)) routes.set(next, [...path, next]);
    }
  }
  return routes;
}

export async function network(ca) {
  const ports = new Map();

  async function connect(peer) {
    const socket = net.createConnection(ports.get(peer), '127.0.0.1');
    socket.on('error', () => socket.destroy());
    socket.setTimeout(10_000, () => socket.destroy());
    await once(socket, 'connect');
    socket.setNoDelay(true);
    return socket;
  }

  for (const node of nodes) {
    const identity = ca.issue(node);
    const server = net.createServer(async socket => {
      socket.on('error', () => socket.destroy());
      socket.setNoDelay(true);
      socket.setTimeout(10_000, () => socket.destroy());
      const input = lines(socket);
      let onward;

      try {
        const route = (await input.next()).value;
        const path = JSON.parse(route);
        frameLength(route);
        if (!Array.isArray(path) || path.length >= nodes.length) throw new Error('Некоректний маршрут');

        if (!path.length) {
          await serverSide(channel(socket, input), identity);
          return;
        }

        const [next, ...rest] = path;
        if (!links[node].includes(next)) throw new Error('Немає прямого зв’язку');
        onward = await connect(next);
        onward.on('error', () => socket.destroy());
        onward.write(JSON.stringify(rest) + '\n');
        onward.pipe(socket);

        for await (const frame of input) {
          frameLength(frame);
          onward.write(frame + '\n');
        }
      } catch {
        socket.destroy();
      } finally {
        onward?.destroy();
        socket.end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    server.unref();
    ports.set(node, server.address().port);
  }

  async function deliver(path, message) {
    const socket = await connect(path[1]);
    const stats = { frames: 0, maxBytes: 0 };
    try {
      socket.write(JSON.stringify(path.slice(2)) + '\n');
      const result = await clientSide(channel(socket, lines(socket), stats), path.at(-1), ca, message);
      return { route: path.join(' → '), ...result, ...stats };
    } finally {
      socket.end();
    }
  }

  return async function transmit(from, to, message) {
    const routes = pathsFrom(from);
    if (to !== 'all') return [await deliver(routes.get(to), message)];

    const received = new Map([[from, message]]);
    const deliveries = [];
    for (const [peer, path] of routes) {
      if (peer === from) continue;
      const parent = path.at(-2);
      const delivery = await deliver([parent, peer], received.get(parent));
      received.set(peer, delivery.ack.slice('Отримано: '.length));
      deliveries.push(delivery);
    }
    return deliveries;
  };
}
