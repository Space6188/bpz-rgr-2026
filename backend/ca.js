import express from 'express';
import forge from 'node-forge';
import { randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';

const { pki, md } = forge;

function certificate(name, issuer) {
  const keys = pki.rsa.generateKeyPair(2048);
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01' + randomBytes(15).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - 1000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  cert.setSubject([{ name: 'commonName', value: name }]);
  cert.setIssuer(issuer ? issuer.cert.subject.attributes : cert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: !issuer },
    { name: 'keyUsage', keyCertSign: !issuer, keyEncipherment: Boolean(issuer) },
  ]);
  cert.sign(issuer ? issuer.key : keys.privateKey, md.sha256.create());
  return { cert, key: keys.privateKey };
}

function isCurrent(cert) {
  const now = Date.now();
  return Date.parse(cert.validFrom) <= now && now <= Date.parse(cert.validTo);
}

export async function authority() {
  const root = certificate('Lab Root CA');
  const trusted = new X509Certificate(pki.certificateToPem(root.cert));
  const api = express();
  api.use(express.json({ limit: '4kb' }));

  api.post('/verify', (req, res) => {
    try {
      const { pem, peer } = req.body;
      const node = new X509Certificate(pem);
      const valid = trusted.ca && isCurrent(trusted) && trusted.verify(trusted.publicKey) &&
        isCurrent(node) && !node.ca && node.subject === 'CN=' + peer &&
        node.checkIssued(trusted) && node.verify(trusted.publicKey);
      res.sendStatus(valid ? 204 : 403);
    } catch {
      res.sendStatus(400);
    }
  });

  const server = api.listen(0, '127.0.0.1');
  await once(server, 'listening');
  server.unref();
  const url = 'http://127.0.0.1:' + server.address().port + '/verify';

  return {
    issue(name) {
      const node = certificate(name, root);
      return { pem: pki.certificateToPem(node.cert), key: pki.privateKeyToPem(node.key) };
    },
    async verify(pem, peer) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pem, peer }),
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) throw new Error('CA відхилив сертифікат вузла ' + peer);
      return new X509Certificate(pem).publicKey;
    },
  };
}
