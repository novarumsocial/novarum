import { afterAll, expect, mock, test } from 'bun:test';
import net from 'node:net';

// a proxy that only records the CONNECT line and hangs up
const connects: string[] = [];
const proxy = net.createServer((socket) => {
  socket.once('data', (data) => {
    connects.push(data.toString().split('\r\n')[0]!);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
});
await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
const proxyUrl = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;

const configPath = '../../utils/config';
const realConfig = { ...(await import(configPath)) };
mock.module(configPath, () => ({
  ...realConfig,
  getConfig: () => ({ ...realConfig.getConfig(), network: { proxy_url: proxyUrl } }),
}));
// signing needs the homeserver keys from the database, which unit tests don't have, and
// remote.example doesn't resolve, which only the proxy may care about
const discoveryPath = '../../utils/discovery';
const realDiscovery = { ...(await import(discoveryPath)) };
mock.module(discoveryPath, () => ({
  ...realDiscovery,
  assertSafeFederationUrl: async () => {},
  signFederationRequest: async () => ({ signingString: '', headers: {} }),
}));
const { openSignedSocket } = await import('../../utils/federationRealtime');

afterAll(() => {
  mock.module(configPath, () => realConfig);
  mock.module(discoveryPath, () => realDiscovery);
  proxy.close();
});

test('bridge sockets go through network.proxy_url', async () => {
  const socket = await openSignedSocket(
    { baseUrl: 'https://remote.example' },
    '/federation/realtime'
  );
  await new Promise((resolve) => socket.addEventListener('close', resolve));
  expect(connects).toEqual(['CONNECT remote.example:443 HTTP/1.1']);
});
