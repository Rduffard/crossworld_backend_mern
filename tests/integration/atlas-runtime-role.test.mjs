import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { startHttp, stopHttp } from '../helpers/http.mjs';
import { startTestMongo } from '../support/mongo-fixture.mjs';

const require = createRequire(import.meta.url);
const mongoose = require('mongoose');
const origin = 'https://crossworldcreative.com';
const runtimeActions = ['find', 'insert', 'update', 'remove', 'createCollection', 'createIndex'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function createRuntimeUser(fixture) {
  const password = randomBytes(32).toString('base64url');
  const root = new mongoose.mongo.MongoClient(fixture.adminUri);
  try {
    const admin = root.db('admin');
    await admin.command({
      createRole: 'fixture_runtime_role', roles: [],
      privileges: [{ resource: { db: fixture.database, collection: '' }, actions: runtimeActions }],
    });
    await admin.command({ createUser: 'fixture_runtime', pwd: password, roles: ['fixture_runtime_role'] });
    await root.db('safeguard_unrelated').collection('examples').insertOne({ name: 'Synthetic unrelated record' });
  } finally {
    await root.close();
  }
  return fixture.authUri('fixture_runtime', password);
}

async function restoreSyntheticArchive(source, target, toolsDir) {
  const started = performance.now();
  const backupPassword = randomBytes(32).toString('base64url');
  const root = new mongoose.mongo.MongoClient(source.adminUri);
  try {
    await root.db('admin').command({ createUser: 'fixture_backup', pwd: backupPassword,
      roles: [{ role: 'read', db: source.database }] });
  } finally {
    await root.close();
  }
  const config = join(source.dir, 'dump.yml');
  await writeFile(config, 'uri: ' + JSON.stringify(source.authUri('fixture_backup', backupPassword)) + '\n', { mode: 0o600 });
  const backupUser = new mongoose.mongo.MongoClient(source.authUri('fixture_backup', backupPassword));
  try {
    await assert.rejects(backupUser.db().collection('runtime_operation_check').insertOne({ value: 'denied' }), { code: 13 });
  } finally {
    await backupUser.close();
  }

  function databaseTool(name, args, options = {}) {
    const executable = join(toolsDir, process.platform === 'win32' ? name + '.exe' : name);
    return execFileSync(executable, args, { windowsHide: true, timeout: 25000, maxBuffer: 8 * 1024 * 1024, ...options });
  }

  const dump = databaseTool('mongodump', ['--config', config, '--db', source.database, '--gzip', '--archive', '--quiet']);
  const recoveredAt = new Date().toISOString();
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  const encrypt = createCipheriv('aes-256-gcm', key, nonce);
  const ciphertext = Buffer.concat([encrypt.update(dump), encrypt.final()]);
  const tag = encrypt.getAuthTag();
  const ciphertextPath = join(target.dir, 'synthetic.archive.enc');
  await writeFile(ciphertextPath, ciphertext, { mode: 0o600 });
  const protectedCopy = await readFile(ciphertextPath);
  assert.equal(hash(protectedCopy), hash(ciphertext));
  const decrypt = createDecipheriv('aes-256-gcm', key, nonce);
  decrypt.setAuthTag(tag);
  const archive = Buffer.concat([decrypt.update(protectedCopy), decrypt.final()]);

  const restoreConfig = join(target.dir, 'restore.yml');
  await writeFile(restoreConfig, 'uri: ' + JSON.stringify(target.adminUri) + '\n', { mode: 0o600 });
  const selection = source.database + '.*';
  databaseTool('mongorestore', ['--config', restoreConfig, '--gzip', '--archive', '--quiet', '--stopOnError',
    '--nsInclude', selection, '--nsFrom', selection, '--nsTo', target.database + '.*'], { input: archive });
  return { recoveredAt, started };
}

test('Atlas runtime role preserves app operations and denies unrelated data and administrative access', { timeout: 180000 }, async t => {
  const fixture = await startTestMongo(t, { authenticated: true });
  const runtimeUri = await createRuntimeUser(fixture);

  process.env.DOTENV_CONFIG_QUIET = 'true';
  process.env.JWT_SECRET = randomBytes(32).toString('base64url');
  process.env.DB_URI = runtimeUri;
  const express = require('express');
  const router = require('../../src/routes/index');
  const app = express();
  app.use(express.json());
  app.use(router);
  app.use(require('celebrate').errors());
  app.use(require('../../src/core/middleware/errorHandler'));
  let server;
  let io;
  try {
    await mongoose.connect(runtimeUri, { serverSelectionTimeoutMS: 5000 });
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const db = mongoose.connection.db;
    const unauthorized = { code: 13 };
    await assert.rejects(mongoose.connection.getClient().db('safeguard_unrelated').collection('examples').findOne({}), unauthorized);
    await assert.rejects(mongoose.connection.getClient().db('admin').command({ usersInfo: 1 }), unauthorized);
    await assert.rejects(mongoose.connection.getClient().db('admin').command({ serverStatus: 1 }), unauthorized);

    const probe = db.collection('runtime_operation_check');
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await probe.insertOne({ _id: 'fixture', value: 1 }, { session });
        await probe.updateOne({ _id: 'fixture' }, { $set: { value: 2 } }, { session });
        assert.equal((await probe.findOne({ _id: 'fixture' }, { session })).value, 2);
        assert.equal((await probe.deleteOne({ _id: 'fixture' }, { session })).deletedCount, 1);
      });
    } finally {
      await session.endSession();
    }

    server = await startHttp(app);
    const { Server } = require('socket.io');
    io = new Server(server);
    require('../../src/modules/community/sockets/communitySocket').registerCommunitySockets(io);
    const base = 'http://127.0.0.1:' + server.address().port;
    async function request(path, status, { method = 'GET', headers, json, body } = {}) {
      const response = await fetch(base + path, {
        method, redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: { ...headers, ...(json && { 'Content-Type': 'application/json' }) },
        body: json ? JSON.stringify(json) : body,
      });
      assert.equal(response.status, status, method + ' ' + path);
      return response;
    }
    async function signIn(name, email) {
      const credentials = { email, password: 'Synthetic role test password' };
      const signup = await request('/auth/signup', 201, { method: 'POST', json: { name, ...credentials } });
      const user = await signup.json();
      const signin = await request('/auth/signin', 200, { method: 'POST', headers: { origin,
        'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, body: gzipSync(JSON.stringify(credentials)) });
      return { user, token: (await signin.json()).token, cookie: signin.headers.get('set-cookie').split(';')[0] };
    }

    const owner = await signIn('Fixture owner', 'owner@example.com');
    const visitor = await signIn('Fixture visitor', 'visitor@example.com');
    const headers = { authorization: 'Bearer ' + owner.token };
    process.env.CROSSWORLD_OWNER_ID = owner.user._id;
    await request('/auth/session', 200, { headers: { origin, cookie: owner.cookie } });
    const launchState = randomBytes(32).toString('base64url');
    const launch = await request('/auth/session/launch?app=ops&state=' + launchState, 303, { headers: { cookie: owner.cookie } });
    const callback = new URL(launch.headers.get('location'));
    assert.equal(callback.pathname, '/sso/callback');
    const redeemed = await request('/auth/session/redeem', 200, { method: 'POST',
      json: { ticket: callback.searchParams.get('ticket'), app: 'ops', state: launchState } });
    await request('/auth/session/service', 204, { method: 'POST', json: { ...(await redeemed.json()), app: 'ops' } });

    const created = await request('/squash/projects', 201, { method: 'POST', headers,
      json: { name: 'Synthetic role test project' } });
    const project = await created.json();
    const work = '/squash/projects/' + project._id + '/work';
    const createdWork = await request(work, 201, { method: 'POST', headers,
      json: { type: 'release', title: 'Synthetic role test release' } });
    const item = await createdWork.json();
    const bytes = Buffer.from('synthetic private evidence');
    const form = new FormData();
    form.set('file', new Blob([bytes]), 'synthetic.txt');
    const uploaded = await request(work + '/' + item.id + '/attachments', 201, { method: 'POST', headers, body: form });
    const attachmentPath = work + '/' + item.id + '/attachments/' + (await uploaded.json()).id;
    const attachment = await request(attachmentPath, 200, { headers });
    assert.equal(hash(Buffer.from(await attachment.arrayBuffer())), hash(bytes));
    await request(attachmentPath, 404, { headers: { authorization: 'Bearer ' + visitor.token } });
    await request('/community/spaces', 200, { headers });
    const polling = await request('/socket.io/?EIO=4&transport=polling', 200);
    assert.match(await polling.text(), /^0\{"sid"/);

    if (process.env.CW_SAFEGUARD_MONGO_TOOLS) {
      const target = await startTestMongo(t, { authenticated: true });
      const targetUri = await createRuntimeUser(target);
      const { recoveredAt, started } = await restoreSyntheticArchive(fixture, target, process.env.CW_SAFEGUARD_MONGO_TOOLS);
      await mongoose.disconnect();
      await mongoose.connect(targetUri, { serverSelectionTimeoutMS: 5000 });
      const restored = await request(attachmentPath, 200, { headers });
      assert.equal(hash(Buffer.from(await restored.arrayBuffer())), hash(bytes));
      await request(attachmentPath, 404, { headers: { authorization: 'Bearer ' + visitor.token } });
      await request('/auth/session', 200, { headers: { origin, cookie: owner.cookie } });
      await request('/community/spaces', 200, { headers });
      t.diagnostic('Synthetic recovery point ' + recoveredAt + ', elapsed through app checks ' +
        Math.round(performance.now() - started) + ' ms');
    }
    await request('/auth/session/logout', 204, { method: 'POST', headers: { origin, cookie: owner.cookie } });
    await request('/auth/session', 401, { headers: { origin, cookie: owner.cookie } });
  } finally {
    io?.engine.close();
    if (server) await stopHttp(server);
    await mongoose.disconnect();
  }
});
