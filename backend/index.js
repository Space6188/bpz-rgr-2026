import { fileURLToPath } from 'node:url';
import express from 'express';
import { authority } from './ca.js';
import { mtu, network, nodes } from './network.js';

const host = '127.0.0.1';
const port = 3107;
const origin = 'http://' + host + ':' + port;
const transmit = await network(await authority());
const app = express();

app.disable('x-powered-by');
app.use((req, res, next) => {
  if (req.get('host') !== host + ':' + port) return res.sendStatus(421);
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  if (req.method === 'POST' && (req.get('origin') !== origin || !req.is('application/json'))) {
    return res.status(403).json({ error: 'Відкрийте форму на ' + origin + '.' });
  }
  next();
});
app.use(express.json({ limit: '4kb' }));

app.post('/api/message', async (req, res, next) => {
  const { from, to, message } = req.body;
  if (!nodes.includes(from) || !(to === 'all' || nodes.includes(to)) || from === to) {
    return res.status(400).json({ error: 'Виберіть різні вузли або режим «Усім».' });
  }
  if (typeof message !== 'string' || !message.trim() || message.length > 240) {
    return res.status(400).json({ error: 'Введіть повідомлення від 1 до 240 символів.' });
  }
  try {
    res.json({ MTU: mtu, deliveries: await transmit(from, to, message) });
  } catch (error) {
    next(error);
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Маршрут не знайдено.' }));
app.use(express.static(fileURLToPath(new URL('../dist', import.meta.url))));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  res.status(error.status || 502).json({ error: 'Не вдалося передати повідомлення. Перевірте дані й повторіть спробу.' });
});

const server = app.listen(port, host, () => console.log('РГР · ' + origin));
server.on('error', error => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error('Порт ' + port + ' уже зайнятий. Перевірте ' + origin + ' або зупиніть попередній запуск.');
  process.exitCode = 1;
});
