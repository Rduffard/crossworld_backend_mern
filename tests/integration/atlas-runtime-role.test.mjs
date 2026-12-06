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
const restoreActions = ['find', 'insert', 'listCollections', 'listIndexes', 'createCollection', 'createIndex'];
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

async function collectionManifest(db) {
  const collections = await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray();
  const names = collections.map(collection => collection.name).filter(name => !name.startsWith('system.')).sort();
  return Promise.all(names.map(async name => {
    const collection = db.collection(name);
    const [documents, indexes] = await Promise.all([collection.countDocuments(), collection.listIndexes().toArray()]);
    // The sequence of keys in a compound index is part of its definition.
    const definitions = indexes.map(({ key, ...options }) => ({ ...options, key: Object.entries(key) }));
    definitions.sort((left, right) => left.name.localeCompare(right.name));
    return { name, documents, indexes: definitions };
  }));
}

async function createRestoreUser(fixture) {
  const password = randomBytes(32).toString('base64url');
  const root = new mongoose.mongo.MongoClient(fixture.adminUri);
  try {
    const admin = root.db('admin');
    await admin.command({
      createRole: 'fixture_restore_role', roles: [],
      privileges: [{ resource: { db: fixture.database, collection: '' }, actions: restoreActions }],
    });
    await admin.command({ createUser: 'fixture_restore', pwd: password, roles: ['fixture_restore_role'] });
  } finally {
    await root.close();
  }
  return fixture.authUri('fixture_restore', password);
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
  const backupUser = new mongoose.mongo.MongoClient(source.authUri('fixture_backup', backupPassword), { maxPoolSize: 6 });
  let expected;
  try {
    await assert.rejects(backupUser.db().collection('runtime_operation_check').insertOne({ value: 'denied' }), { code: 13 });
    expected = await collectionManifest(backupUser.db());
    assert.ok(expected.some(collection => collection.documents > 0), 'Recovery fixture contains records');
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
  const restoreUri = await createRestoreUser(target);
  const restoreUser = new mongoose.mongo.MongoClient(restoreUri, { maxPoolSize: 6 });
  try {
    await assert.rejects(restoreUser.db('admin').command({ usersInfo: 1 }), { code: 13 });
    await assert.rejects(restoreUser.db('safeguard_unrelated').collection('examples').findOne({}), { code: 13 });
    assert.deepEqual(await collectionManifest(restoreUser.db()), [], 'Restore namespace is empty');
    await writeFile(restoreConfig, 'uri: ' + JSON.stringify(restoreUri) + '\n', { mode: 0o600 });
    const selection = source.database + '.*';
    databaseTool('mongorestore', ['--config', restoreConfig, '--gzip', '--archive', '--quiet', '--stopOnError',
      '--nsInclude', selection, '--nsFrom', selection, '--nsTo', target.database + '.*'], { input: archive });
    const restored = await collectionManifest(restoreUser.db());
    assert.deepEqual(restored, expected, 'Collection counts and index definitions match the captured fixture');
    return { recoveredAt, started, collections: restored.length,
      documents: restored.reduce((total, collection) => total + collection.documents, 0),
      indexes: restored.reduce((total, collection) => total + collection.indexes.length, 0) };
  } finally {
    await restoreUser.close();
  }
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
    const password = 'Synthetic role test password';
    async function signIn(email) {
      const signin = await request('/auth/signin', 200, { method: 'POST', headers: { origin,
        'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, body: gzipSync(JSON.stringify({ email, password })) });
      return { ...(await signin.json()), cookie: signin.headers.get('set-cookie').split(';')[0] };
    }

    const ownerEmail = 'owner@example.com';
    const visitorEmail = 'visitor@example.com';
    await request('/auth/signup', 201, { method: 'POST', json: { name: 'Fixture owner', email: ownerEmail, password } });
    await request('/auth/signup', 201, { method: 'POST', json: { name: 'Fixture visitor', email: visitorEmail, password } });
    const owner = await signIn(ownerEmail);
    const visitor = await signIn(visitorEmail);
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
      const recovery = await restoreSyntheticArchive(fixture, target, process.env.CW_SAFEGUARD_MONGO_TOOLS);
      await mongoose.disconnect();
      await mongoose.connect(targetUri, { serverSelectionTimeoutMS: 5000 });
      await request('/auth/session', 200, { headers: { origin, cookie: owner.cookie } });
      const restoredOwner = await signIn(ownerEmail);
      assert.equal(restoredOwner.user._id, owner.user._id);
      assert.notEqual(restoredOwner.token, owner.token);
      const restoredHeaders = { authorization: 'Bearer ' + restoredOwner.token };
      const restored = await request(attachmentPath, 200, { headers: restoredHeaders });
      assert.equal(hash(Buffer.from(await restored.arrayBuffer())), hash(bytes));
      await request(attachmentPath, 404, { headers: { authorization: 'Bearer ' + visitor.token } });
      await request('/community/spaces', 200, { headers: restoredHeaders });
      t.diagnostic('Synthetic recovery point ' + recovery.recoveredAt + ', elapsed through app checks ' +
        Math.round(performance.now() - recovery.started) + ' ms, reconciled ' + recovery.collections +
        ' collections, ' + recovery.documents + ' documents and ' + recovery.indexes + ' index definitions');
    } else {
      t.diagnostic('Archive restore requires CW_SAFEGUARD_MONGO_TOOLS and was not exercised.');
    }
    await request('/auth/session/logout', 204, { method: 'POST', headers: { origin, cookie: owner.cookie } });
    await request('/auth/session', 401, { headers: { origin, cookie: owner.cookie } });
  } finally {
    io?.engine.close();
    if (server) await stopHttp(server);
    await mongoose.disconnect();
  }
});
