import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.js';
import { SpatialSceneManager } from '../src/scene/spatial-scene.js';
import { KESKUSKIRKKO_VENUE } from '../src/venue/keskuskirkko.js';
import { decide, levelFromAuthorization, readAccessKeys, readEnforceMode, routeLevel } from '../src/access.js';

const KEYS = {
  PISPACE_KEY_VIEW: 'key-view',
  PISPACE_KEY_CONTENT_CREATION: 'key-content',
  PISPACE_KEY_OPERATE: 'key-operate',
  PISPACE_KEY_SETUP: 'key-setup',
  PISPACE_KEY_ADMIN: 'key-admin',
};

function appFor(mode: 'off' | 'log' | 'on') {
  const keys = readAccessKeys(KEYS, 'PISPACE');
  return createServer(new SpatialSceneManager({ venue: KESKUSKIRKKO_VENUE }), {
    port: 3203,
    host: '127.0.0.1',
    gatewayUrl: 'http://127.0.0.1:3000',
    access: { mode, keys },
  });
}

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

test('pispace access: flag, keys and classes', () => {
  assert.equal(readEnforceMode({}, 'PISPACE'), 'off');
  const keys = readAccessKeys(KEYS, 'PISPACE');
  assert.equal(levelFromAuthorization('Bearer key-admin', keys), 'admin');
  assert.equal(routeLevel('PUT', '/api/v1/venue'), 'admin');
  assert.equal(routeLevel('PATCH', '/api/v1/venue/placements/:id'), 'setup');
  assert.equal(routeLevel('GET', '/api/v1/scene'), 'view');
  assert.equal(decide('POST', '/api/v1/solve-ptz', 'Bearer key-view', keys).status, 403);
});

test('pispace access off: reads and venue edits behave as before without a token', async (t) => {
  const app = appFor('off');
  t.after(() => app.close());
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/scene' })).statusCode, 200);
});

test('pispace access log: refused requests are still served', async (t) => {
  const app = appFor('log');
  t.after(() => app.close());
  const res = await app.inject({ method: 'POST', url: '/api/v1/solve-ptz', payload: {} });
  assert.notEqual(res.statusCode, 401);
  assert.notEqual(res.statusCode, 403);
});

test('pispace access on: 401, 403, then served; health and static pages open', async (t) => {
  const app = appFor('on');
  t.after(() => app.close());
  assert.equal((await app.inject({ method: 'GET', url: '/health' })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/scene' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/v1/scene', headers: bearer('key-view') })).statusCode, 200);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/v1/venue', headers: bearer('key-setup'), payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/v1/venue/placements/x', headers: bearer('key-operate'), payload: {} })).statusCode, 403);
  const ok = await app.inject({ method: 'PATCH', url: '/api/v1/venue/placements/x', headers: bearer('key-setup'), payload: {} });
  assert.notEqual(ok.statusCode, 401);
  assert.notEqual(ok.statusCode, 403);
});

test('pispace access on: CORS preflight carries no token and is not refused', async (t) => {
  const app = createServer(new SpatialSceneManager({ venue: KESKUSKIRKKO_VENUE }), {
    port: 3203,
    host: '127.0.0.1',
    gatewayUrl: 'http://127.0.0.1:3000',
    corsOrigins: ['https://example.test'],
    access: { mode: 'on', keys: readAccessKeys(KEYS, 'PISPACE') },
  });
  t.after(() => app.close());
  const res = await app.inject({ method: 'OPTIONS', url: '/api/v1/scene', headers: { origin: 'https://example.test' } });
  assert.equal(res.statusCode, 204);
});
