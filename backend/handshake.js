import assert from 'node:assert/strict';
import {
  constants, createCipheriv, createDecipheriv, createHash,
  hkdfSync, privateDecrypt, publicEncrypt, randomBytes,
} from 'node:crypto';

const encode = buffer => buffer.toString('base64url');
const decode = value => Buffer.from(value, 'base64url');
const rsaOptions = key => ({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' });

function deriveKeys(premaster, clientRandom, serverRandom) {
  const salt = Buffer.concat([decode(clientRandom), decode(serverRandom)]);
  const derive = direction => Buffer.from(hkdfSync('sha256', premaster, salt, 'kpi-lab/' + direction, 32));
  return { client: derive('client'), server: derive('server') };
}

function seal(key, text, label) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(label));
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return { iv: encode(nonce), data: encode(ciphertext), tag: encode(cipher.getAuthTag()) };
}

function open(key, record, label) {
  const decipher = createDecipheriv('aes-256-gcm', key, decode(record.iv));
  decipher.setAAD(Buffer.from(label));
  decipher.setAuthTag(decode(record.tag));
  return Buffer.concat([decipher.update(decode(record.data)), decipher.final()]).toString('utf8');
}

function finished(role, transcript) {
  return role + ' finished ' + createHash('sha256').update(transcript).digest('base64url');
}

export async function serverSide(io, { pem, key: privateKey }) {
  const clientRandom = await io.receive('ClientHello');
  const serverRandom = encode(randomBytes(32));
  await io.send('ServerHello', { serverRandom, pem });

  const encrypted = await io.receive('ClientKeyExchange');
  const premaster = privateDecrypt(rsaOptions(privateKey), decode(encrypted));
  assert.equal(premaster.length, 48);
  const keys = deriveKeys(premaster, clientRandom, serverRandom);
  const transcript = [clientRandom, serverRandom, pem, encrypted].join('|');

  const clientProof = await io.receive('ClientFinished');
  assert.equal(open(keys.client, clientProof, 'client-finished'), finished('client', transcript));
  await io.send('ServerFinished', seal(keys.server, finished('server', transcript), 'server-finished'));

  const data = await io.receive('ApplicationData');
  const message = open(keys.client, data, 'message');
  await io.send('Acknowledgement', seal(keys.server, 'Отримано: ' + message, 'ack'));
}

export async function clientSide(io, peer, ca, message) {
  const clientRandom = encode(randomBytes(32));
  await io.send('ClientHello', clientRandom);

  const { serverRandom, pem } = await io.receive('ServerHello');
  const publicKey = await ca.verify(pem, peer);
  const premaster = randomBytes(48);
  const encrypted = encode(publicEncrypt(rsaOptions(publicKey), premaster));
  await io.send('ClientKeyExchange', encrypted);

  const keys = deriveKeys(premaster, clientRandom, serverRandom);
  const transcript = [clientRandom, serverRandom, pem, encrypted].join('|');
  await io.send('ClientFinished', seal(keys.client, finished('client', transcript), 'client-finished'));
  const serverProof = await io.receive('ServerFinished');
  assert.equal(open(keys.server, serverProof, 'server-finished'), finished('server', transcript));

  const data = seal(keys.client, message, 'message');
  await io.send('ApplicationData', data);
  const reply = await io.receive('Acknowledgement');
  const ack = open(keys.server, reply, 'ack');
  assert.equal(ack, 'Отримано: ' + message);

  return {
    ack,
    trace: [
      ['ClientHello', '32 байти випадкових даних · ' + clientRandom.slice(0, 12) + '…'],
      ['ServerHello', '32 байти випадкових даних · ' + serverRandom.slice(0, 12) + '… · X.509'],
      ['Перевірка X.509', 'CA підтвердив сертифікат вузла ' + peer],
      ['ClientKeyExchange', 'RSA-OAEP · 48 байтів premaster → ' + decode(encrypted).length + ' байтів шифротексту'],
      ['Ключі сеансу', 'HKDF-SHA256 · два ключі по 32 байти'],
      ['Finished', 'Клієнт і сервер підтвердили рукостискання через AES-256-GCM'],
      ['ApplicationData', 'AES-256-GCM · ' + decode(data.data).length + ' байтів шифротексту · тег 16 байтів'],
    ],
    ciphertext: data.data,
  };
}
