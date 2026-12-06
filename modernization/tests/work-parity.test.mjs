import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const candidate = process.env.WORKSHOP_NODE_ROOT;
const appUrl = 'http://127.0.0.1:5087';
const issuer = 'crossworld-session';
const signingKey = 'workshop-only-synthetic-squash-signing-key';
const projectId = '100000000000000000000001';
const archivedProjectId = '100000000000000000000002';
const userId = account => String(account).padStart(24, '0');
const sessionId = account => String(account).padStart(64, '0');
const workId = number => '10000000-0000-4000-8000-' + String(number).padStart(12, '0');
const attachmentId = number => 'a0000000-0000-4000-8000-' + String(number).padStart(12, '0');
const attachmentPath = (item, attachment) => `/${workId(item)}/attachments/${attachmentId(attachment)}`;
const psql = process.env.WORKSHOP_PSQL || 'psql';

function query(sql, role = 'reader') {
  return runSql(['-c', sql], role);
}

function runSql(args, role) {
  return execFileSync(psql, ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '55432',
    '-U', 'workshop_' + role, '-d', 'crossworld_workshop', ...args], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, PGCLIENTENCODING: 'UTF8', PGPASSWORD: `workshop-${role}-synthetic` },
  }).trim();
}

test('same disposable Work fixture agrees on Node/Mongo and .NET/PostgreSQL', async t => {
  assert.ok(candidate, 'Set WORKSHOP_NODE_ROOT to the pinned admitted Squash Node checkout');
  const candidateRoot = resolve(candidate);
  const revision = process.env.WORKSHOP_NODE_REVISION;
  assert.match(revision ?? '', /^[a-f0-9]{40}$/, 'Set WORKSHOP_NODE_REVISION to the full Node backend Git SHA');
  const git = (...args) => execFileSync('git', args, { cwd: candidateRoot, encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(git('rev-parse', 'HEAD'), revision, 'The comparison must use the expected Node revision');
  assert.equal(git('status', '--porcelain', '--', 'src', 'package-lock.json', 'tests/helpers/http.mjs', 'tests/support/mongo-fixture.mjs'), '',
    'The Node source and fixture helpers must match the pinned revision');
  console.log('Node comparison revision:', revision);
  const require = createRequire(join(candidateRoot, 'package.json'));
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = signingKey;
  process.env.SQUASH_ADMISSION_ACCOUNT_IDS = [1, 2, 3, 4, 6].map(userId).join(',');
  const { startTestMongo } = await import(pathToFileURL(join(candidateRoot, 'tests/support/mongo-fixture.mjs')));
  const { startHttp, stopHttp } = await import(pathToFileURL(join(candidateRoot, 'tests/helpers/http.mjs')));
  const { uri } = await startTestMongo(t);
  const mongoose = require('mongoose');
  const jwt = require('jsonwebtoken');
  const express = require('express');
  const { parse: parseDisposition } = require('content-disposition');
  const User = require('./src/modules/users/model');
  const Project = require('./src/modules/squash/projects/model');
  const { Graph, Attachment } = require('./src/modules/squash/work/model');
  const app = express();
  app.use('/squash', require('./src/modules/squash/routes'));
  app.use(require('./src/core/middleware/errorHandler'));
  await mongoose.connect(uri);
  const server = await startHttp(app);
  t.after(async () => {
    await stopHttp(server);
    await mongoose.disconnect();
  });

  const fixture = JSON.parse(query(`SELECT json_build_object(
    'subjects', (SELECT json_agg(subject ORDER BY id) FROM workshop.subject subject),
    'projects', (SELECT json_agg(project ORDER BY id) FROM workshop.project project),
    'memberships', (SELECT json_agg(membership) FROM workshop.membership membership),
    'items', (SELECT json_agg(item ORDER BY number) FROM workshop.work_item item),
    'edges', (SELECT json_agg(edge ORDER BY position) FROM workshop.work_edge edge),
    'history', (SELECT json_agg(history ORDER BY position) FROM workshop.work_history history),
    'attachments', (SELECT json_agg(attachment ORDER BY position) FROM workshop.work_attachment attachment),
    'contents', (SELECT json_agg(json_build_object('projectId', blob.project_id, 'itemId', blob.item_id,
      'id', blob.attachment_id, 'hex', encode(blob.content, 'hex'))) FROM workshop.work_attachment_content blob),
    'publicProjects', (SELECT json_agg(demo) FROM workshop.public_project demo),
    'publicItems', (SELECT json_agg(item ORDER BY position) FROM workshop.public_item item))`));
  const objectId = id => new mongoose.Types.ObjectId(id);
  await User.collection.insertMany(fixture.subjects.map(subject => ({
    _id: objectId(subject.id), name: subject.name, email: `${subject.id}@example.invalid`,
  })));
  const sessions = mongoose.model('CrossworldSession');
  await sessions.collection.insertMany(fixture.subjects.map(subject => ({
    _id: sessionId(Number(subject.id)), userId: objectId(subject.id), expiresAt: new Date('2099-01-01Z'),
  })));
  await Attachment.collection.insertMany(fixture.contents.map(blob => ({
    _id: blob.id, projectId: objectId(blob.projectId), itemId: blob.itemId, content: Buffer.from(blob.hex, 'hex'),
  })));
  for (const project of fixture.projects) {
    const membership = fixture.memberships.filter(row => row.project_id === project.id);
    const publicProject = fixture.publicProjects.find(row => row.project_id === project.id);
    const publicItems = fixture.publicItems.filter(row => row.project_id === project.id).map(row => ({
      number: row.number, title: row.title, type: row.type, status: row.status, priority: row.priority,
      parentNumber: row.parent_number, ...(row.discipline && { discipline: row.discipline }),
      description: 'Private fields must not leave the published projection',
    }));
    await Project.collection.insertOne({
      _id: objectId(project.id), slug: project.slug, name: publicProject?.name ?? project.slug, updatedAt: new Date(project.updated_at),
      ...(project.archived_at && { archivedAt: new Date(project.archived_at) }),
      ...(publicProject && { visibility: 'public', publicSummary: publicProject.summary, publicDemo: { items: publicItems } }),
      accessRevision: project.access_revision, owner: objectId(membership.find(row => row.role === 'owner').subject_id),
      members: membership.map(row => objectId(row.subject_id)),
      memberRoles: Object.fromEntries(membership.map(row => [row.subject_id, row.role])),
    });
    const items = fixture.items.filter(row => row.project_id === project.id).map(row => {
      const belongsToItem = entry => entry.project_id === row.project_id && entry.item_id === row.id;
      const edges = kind => fixture.edges.filter(edge => belongsToItem(edge) && edge.kind === kind).map(edge => edge.target_id);
      const history = kind => fixture.history.filter(entry => belongsToItem(entry) && entry.kind === kind).map(entry => entry.record);
      return {
        ...row.fields, id: row.id, number: row.number, title: row.title, type: row.type, status: row.status,
        parentId: row.parent_id, ...(row.testing_task_id && { testingTaskId: row.testing_task_id }),
        ...(row.archived_at && { archivedAt: new Date(row.archived_at).toISOString() }),
        ...(row.removed_at && { removedAt: new Date(row.removed_at).toISOString() }),
        prerequisiteIds: edges('prerequisite'), revalidationIds: edges('revalidation'),
        activity: history('activity'), comments: history('comment'),
        attachments: fixture.attachments.filter(belongsToItem).map(file => ({
          id: file.id, name: file.name, size: file.size, authorId: file.author_id, createdAt: new Date(file.created_at).toISOString(),
        })),
      };
    });
    await Graph.collection.insertOne({ _id: objectId(project.id), revision: project.revision, items });
  }

  const token = (account, options = {}, sid = sessionId(account)) => jwt.sign({ _id: userId(account), sid }, signingKey,
    { issuer, audience: 'api', expiresIn: 300, ...options });
  const nodeUrl = 'http://127.0.0.1:' + server.address().port;
  async function privateResponses(label, auth, status, id, suffix, extraHeaders = {}, method = 'GET') {
    const path = '/squash/projects/' + id + '/work' + suffix;
    const headers = { ...(auth && { Authorization: 'Bearer ' + auth }), ...extraHeaders };
    const [source, target] = await Promise.all([nodeUrl, appUrl].map(url => fetch(url + path, { method, headers, cache: 'force-cache' })));
    assert.equal(source.status, status, label + ' Node status');
    assert.equal(target.status, status, label + ' .NET status');
    const headersToCompare = ['cache-control', 'vary'];
    if (!suffix && (status === 200 || status === 304)) headersToCompare.push('etag');
    for (const header of headersToCompare) assert.equal(target.headers.get(header), source.headers.get(header), label + ' ' + header);
    return [source, target];
  }

  async function compare(label, auth, status, id = projectId, extraHeaders = {}, suffix = '') {
    const [source, target] = await privateResponses(label, auth, status, id, suffix, extraHeaders);
    if (status === 304) return;
    const [expected, actual] = await Promise.all([source.json(), target.json()]);
    for (const body of [expected, actual]) body.people?.sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(actual, expected, label + ' body');
    return { etag: target.headers.get('etag'), body: actual };
  }

  async function verifyAttachment(label, auth, project, item, attachment, name, expectedHex) {
    const responses = await privateResponses(label, auth, 200, project, attachmentPath(item, attachment));
    const expected = Buffer.from(expectedHex, 'hex');
    assert.equal(fixture.contents.find(blob => blob.id === attachmentId(attachment)).hex, expectedHex);
    const digest = bytes => createHash('sha256').update(bytes).digest('hex');
    for (const response of responses) {
      assert.equal(response.headers.get('content-type'), 'application/octet-stream');
      assert.equal(response.headers.get('content-length'), String(expected.length));
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      const disposition = parseDisposition(response.headers.get('content-disposition'));
      assert.equal(disposition.type, 'attachment');
      assert.equal(disposition.parameters.filename, name);
      const actual = Buffer.from(await response.arrayBuffer());
      assert.deepEqual(actual, expected, label + ' binary data');
      assert.equal(digest(actual), digest(expected), label + ' SHA-256');
    }
  }

  await compare('anonymous', null, 401);
  await compare('wrong audience', token(1, { audience: 'ops' }), 401);
  await compare('similar audience', token(1, { audience: 'api/' }), 401);
  await compare('multiple audiences', token(1, { audience: ['api', 'ops'] }), 401);
  await compare('expired', token(1, { expiresIn: -1 }), 401);
  await compare('missing session', token(1, {}, 'f'.repeat(64)), 401);
  await compare('unadmitted account', token(5), 403);
  await compare('former member', token(6), 404);
  await compare('nonexistent project', token(1), 404, '100000000000000000000099');
  const owner = await compare('owner', token(1), 200);
  assert.equal(owner.body.role, 'owner');
  assert.equal(owner.body.items.length, 8);
  for (const [account, role] of [[2, 'worker'], [3, 'qa'], [4, 'viewer']]) {
    const { body } = await compare(role, token(account), 200);
    assert.equal(body.role, role);
  }
  const archived = await compare('archived owner read', token(1), 200, archivedProjectId);
  assert.deepEqual(archived.body.items.map(item => item.title), ['Archived project work 1', 'Archived project work 2']);
  assert.deepEqual(archived.body.items[1].waitingOn, [archived.body.items[0].id]);
  await compare('cross-project denial', token(2), 404, archivedProjectId);
  await compare('conditional owner read', token(1), 304, projectId, { 'If-None-Match': owner.etag });
  await compare('different actor ETag', token(4), 200, projectId, { 'If-None-Match': owner.etag });
  await compare('invalid project ID', token(1), 400, 'nonsense');

  const detail = '/' + workId(3);
  const download = attachmentPath(3, 1);
  for (const suffix of ['/' + workId(3), download]) {
    const gets = await privateResponses('representation validators', token(1), 200, projectId, suffix);
    const heads = await privateResponses('HEAD', token(1), 200, projectId, suffix, {}, 'HEAD');
    for (const [index, url] of [nodeUrl, appUrl].entries()) {
      const tag = gets[index].headers.get('etag');
      assert.match(tag, /^W\//u);
      assert.equal(heads[index].headers.get('etag'), tag);
      assert.equal(await heads[index].text(), '');
      const conditioned = await fetch(url + '/squash/projects/' + projectId + '/work' + suffix, {
        headers: { Authorization: 'Bearer ' + token(1), 'If-None-Match': tag }, cache: 'force-cache',
      });
      assert.equal(conditioned.status, 304);
      await gets[index].body.cancel();
    }
  }
  for (const [account, role] of [[1, 'owner'], [2, 'worker'], [3, 'qa'], [4, 'viewer']]) {
    const { body } = await compare(role + ' private detail', token(account), 200, projectId, {}, detail);
    assert.deepEqual(body.comments.map(comment => comment.text), ['Evidence reviewed.', 'Preserve the exact bytes.']);
    assert.deepEqual(body.activity.map(entry => entry.type), ['created', 'attached', 'commented', 'commented']);
    assert.deepEqual(body.attachments.map(attachment => attachment.id), [attachmentId(1), attachmentId(2), attachmentId(3)]);
    await verifyAttachment(role + ' attachment', token(account), projectId, 3, 1, 'Implementation evidence.bin', '0001027f80feff0a0d');
  }
  const listedItem = owner.body.items.find(item => item.id === workId(3));
  assert.equal(listedItem.commentCount, 2);
  assert.equal(listedItem.activityCount, 4);
  assert.equal(listedItem.attachments.length, 3);
  assert.ok(!Object.hasOwn(listedItem, 'activity') && !Object.hasOwn(listedItem, 'comments'));

  for (const [account, status] of [[null, 401], [5, 403], [6, 404]]) {
    const auth = account && token(account);
    await compare('detail denied', auth, status, projectId, {}, detail);
    await compare('attachment denied', auth, status, projectId, {}, download);
  }
  await compare('archived item detail', token(4), 200, projectId, {}, '/' + workId(6));
  await verifyAttachment('archived item UTF-8 filename', token(4), projectId, 6, 4, 'QA notes Ω.bin', 'f00ffac40001070a');
  await verifyAttachment('archived project attachment', token(1), archivedProjectId, 1, 5, 'Earlier project evidence.bin', '01002aff0d');
  await verifyAttachment('zero-byte attachment', token(2), projectId, 3, 3, 'Empty evidence.bin', '');
  await compare('payload stays in its project', token(1), 404, projectId, {}, attachmentPath(1, 5));
  await compare('payload stays on its item', token(1), 404, projectId, {}, attachmentPath(2, 1));
  await compare('archived project requires membership', token(2), 404, archivedProjectId, {}, attachmentPath(1, 5));
  await compare('removed item detail', token(1), 404, projectId, {}, '/' + workId(7));
  await compare('removed item attachment', token(1), 404, projectId, {}, attachmentPath(7, 1));
  await compare('missing attachment bytes', token(1), 404, projectId, {}, attachmentPath(3, 2));
  await compare('invalid attachment identity', token(1), 404, projectId, {}, `${detail}/attachments/not-an-id`);

  const viewerToken = token(4);
  try {
    query(`DELETE FROM workshop.membership WHERE project_id = '${projectId}' AND subject_id = '${userId(4)}'`, 'admin');
    await Project.collection.updateOne({ _id: objectId(projectId) }, { $pull: { members: objectId(userId(4)) } });
    await compare('same token after membership revoked', viewerToken, 404);
    await compare('attachment after membership revoked', viewerToken, 404, projectId, {}, download);
    query(`DELETE FROM workshop.session WHERE id = '${sessionId(4)}'`, 'admin');
    await sessions.deleteOne({ _id: sessionId(4) });
    await compare('same token after session revoked', viewerToken, 401);
    await compare('detail after session revoked', viewerToken, 401, projectId, {}, detail);
  } finally {
    query(`INSERT INTO workshop.membership VALUES ('${projectId}', '${issuer}', '${userId(4)}', 'viewer') ON CONFLICT DO NOTHING;
      INSERT INTO workshop.session VALUES ('${sessionId(4)}', '${issuer}', '${userId(4)}', '2099-01-01T00:00:00Z') ON CONFLICT DO NOTHING`, 'admin');
    await Project.collection.updateOne({ _id: objectId(projectId) }, { $addToSet: { members: objectId(userId(4)) } });
    await sessions.updateOne({ _id: sessionId(4) }, {
      $set: { userId: objectId(userId(4)), expiresAt: new Date('2099-01-01Z') },
    }, { upsert: true });
  }

  const report = JSON.parse(query(`SELECT json_object_agg(type, total) FROM (
    SELECT type, count(*) AS total FROM workshop.work_item
    WHERE project_id = '${projectId}' AND archived_at IS NULL AND removed_at IS NULL GROUP BY type) grouped`));
  assert.deepEqual(report, { bug: 1, milestone: 1, release: 1, task: 4 });

  async function comparePublic(path, status) {
    const [source, target] = await Promise.all([nodeUrl, appUrl].map(url => fetch(url + '/squash/projects/' + path)));
    assert.equal(source.status, status);
    assert.equal(target.status, status);
    assert.equal(target.headers.get('cache-control'), source.headers.get('cache-control'));
    assert.equal(target.headers.get('vary'), source.headers.get('vary'));
    const actual = await target.json();
    assert.deepEqual(actual, await source.json());
    return actual;
  }

  assert.deepEqual((await comparePublic('demos', 200)).map(project => project.id), [projectId]);
  const published = await comparePublic(`${projectId}/public`, 200);
  assert.deepEqual(published.demo.map(item => item.title), ['Published release title', 'Published verification title']);
  assert.deepEqual(published.demo.map(item => item.discipline), [undefined, 'qa']);
  assert.ok(published.demo.every(item => !Object.hasOwn(item, 'description')));
  await comparePublic(`${archivedProjectId}/public`, 404);
  await comparePublic('100000000000000000000099/public', 404);
  await comparePublic('not-a-project-id/public', 400);

  try {
    query(`UPDATE workshop.project SET archived_at = CURRENT_TIMESTAMP WHERE id = '${projectId}'`, 'admin');
    await Project.collection.updateOne({ _id: objectId(projectId) }, { $set: { archivedAt: new Date() } });
    await comparePublic(`${projectId}/public`, 404);
    assert.deepEqual(await comparePublic('demos', 200), []);
    query(`UPDATE workshop.project SET archived_at = NULL WHERE id = '${projectId}';
      DELETE FROM workshop.public_project WHERE project_id = '${projectId}';`, 'admin');
    await Project.collection.updateOne({ _id: objectId(projectId) }, {
      $set: { visibility: 'private', archivedAt: null }, $unset: { publicDemo: 1 },
    });
    await comparePublic(`${projectId}/public`, 404);
    await compare('member retains private Work access', token(1), 200);

    query(`WITH projects AS (
      INSERT INTO workshop.project (id, slug, updated_at, revision, access_revision)
      SELECT '3000000000000000000000' || lpad(n::text, 2, '0'), 'cap-demo-' || n, CURRENT_TIMESTAMP, 0, 0
      FROM generate_series(1, 21) n RETURNING id
    ), demos AS (
      INSERT INTO workshop.public_project SELECT id, 'Cap demo ' || right(id, 2), '' FROM projects RETURNING project_id
    )
    INSERT INTO workshop.public_item (project_id, position, number, title, type, status, priority)
    SELECT project_id, 0, 1, 'Demo task', 'task', 'ready', 'medium' FROM demos`, 'admin');
    await Project.collection.insertMany(Array.from({ length: 21 }, (_, index) => {
      const suffix = String(index + 1).padStart(2, '0');
      return { _id: objectId('3000000000000000000000' + suffix), slug: 'cap-demo-' + suffix,
        name: 'Cap demo ' + suffix, visibility: 'public', publicDemo: { items: [{ number: 1 }] } };
    }));
    const visible = await comparePublic('demos', 200);
    assert.equal(visible.length, 20);
    assert.equal(visible.at(-1).name, 'Cap demo 20');
  } finally {
    runSql(['-f', fileURLToPath(new URL('../database/091-reset-squash-read.sql', import.meta.url))], 'admin');
  }
});
