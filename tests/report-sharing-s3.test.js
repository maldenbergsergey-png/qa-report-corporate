const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { createSessionToken } = require('../auth');

test('corporate login publishes, reads, updates and revokes S3 reports and developer attachments', { timeout: 30000 }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'corporate-s3-'));
  const secret = 'isolated-corporate-s3-session-secret-123456789';
  const accessFile = path.join(dir, 'access'), secretFile = path.join(dir, 'secret'), logFile = path.join(dir, 's3.log');
  writeFileSync(accessFile, 'corporate-fixture-access\n'); writeFileSync(secretFile, 'corporate-fixture-secret\n'); writeFileSync(logFile, '');
  const server = spawn(process.execPath, ['--require', path.join(__dirname, 'fixtures/corporate-s3-preload.cjs'), 'server.js'], {
    cwd: path.resolve(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'development', HOST: '127.0.0.1', PORT: '0', AUTH_SECRET: secret,
      DEV_LOGIN_EMAIL: 'author@example.test', DEV_LOGIN_PASSWORD: 'local-test-only',
      QA_REPORT_PUBLIC_URL: '', APP_PUBLIC_URL: '', PUBLIC_URL: '', REPORTS_DB_PATH: path.join(dir, 'reports.sqlite'),
      QA_STORAGE_ENDPOINT: 'https://storage.example.test', QA_STORAGE_BUCKET: 'corporate-fixture-bucket', QA_STORAGE_REGION: 'eu-central-1',
      QA_STORAGE_ACCESS_KEY: '', QA_STORAGE_SECRET_KEY: '', QA_STORAGE_ACCESS_KEY_FILE: accessFile, QA_STORAGE_SECRET_KEY_FILE: secretFile,
      QA_REPORT_S3_CONFIG_FILE: path.join(dir, 'unused-personal-config.json'), QA_REPORT_TEST_S3: 'enabled', QA_REPORT_TEST_S3_LOG: logFile },
  });
  t.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }); });
  let stderr = '';
  server.stderr.on('data', bytes => { stderr += bytes; });
  const origin = await new Promise((resolve, reject) => {
    server.stdout.on('data', bytes => { const match = /QA Report: (http:\/\/127\.0\.0\.1:\d+)/.exec(bytes.toString()); if (match) resolve(match[1]); });
    server.once('exit', code => reject(new Error(`Server exited ${code}: ${stderr}`)));
  });
  let cookie = '', csrf = '';
  const call = (route, { body, method = body ? 'POST' : 'GET', token, session = cookie, csrfToken = csrf } = {}) => fetch(origin + route, {
    method, redirect: 'manual', headers: { ...(session ? { Cookie: session } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(csrfToken ? { 'X-QA-CSRF-Token': csrfToken } : {}), ...(body ? { Origin: origin, 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const csrfResponse = await call('/api/auth/csrf'); csrf = (await csrfResponse.json()).csrfToken;
  cookie = csrfResponse.headers.get('set-cookie').split(';')[0];
  const login = await call('/api/auth/login', { body: { email: 'author@example.test', password: 'local-test-only', csrfToken: csrf, callbackUrl: '/' } });
  assert.equal(login.status, 200);
  cookie += '; ' + login.headers.get('set-cookie').split(';')[0];
  const main = await (await call('/')).text();
  assert.match(main, /id="publicationMenuButton"/); assert.match(main, /id="linkPublication"/); assert.match(main, /id="shareReportButton"/);
  const availability = await (await call('/api/shared-reports/availability')).json();
  assert.equal(availability.enabled, true); assert.equal(availability.requiresPublishToken, false); assert.equal(availability.publishableKey, undefined);
  const bytes = Buffer.alloc(1024 * 1024, 42), digest = createHash('sha256').update(bytes).digest('hex');
  const file = { id: 'snapshot-file', name: 'evidence.png', type: 'image/png', size: bytes.length, sha256: digest };
  const input = { publishKey: randomBytes(32).toString('base64url'), batchUploads: true, earlyLink: true, files: [file],
    snapshot: { title: 'QA-123', issueUrl: 'https://example.test/browse/QA-123', intro: { text: 'Context', attachments: [file.id] },
      sections: [{ id: 'section', title: '1. Checks', columns: [{ id: 'check', label: 'Проверка' }], rows: [
        { id: 'row', number: '1.1', status: 'НЕ ОК', cells: { check: { text: 'Example' } } },
      ] }] } };
  const atLimitFiles = Array.from({ length: 5 }, (_, index) => ({
    id: `part-${index}`, name: `part-${index}.webm`, type: 'video/webm', size: 50 * 1024 * 1024, sha256: 'a'.repeat(64),
  }));
  const atLimitInput = { ...input, publishKey: randomBytes(32).toString('base64url'), files: atLimitFiles,
    snapshot: { ...input.snapshot, intro: { ...input.snapshot.intro, attachments: atLimitFiles.map(({ id }) => id) } } };
  const atLimit = await call('/api/shared-reports/prepare', { body: atLimitInput });
  assert.equal(atLimit.status, 200, await atLimit.clone().text());
  assert.equal((await atLimit.json()).uploads.length, 5);
  atLimitFiles.push({ id: 'extra', name: 'extra.txt', type: 'text/plain', size: 1, sha256: 'b'.repeat(64) });
  atLimitInput.snapshot.intro.attachments.push('extra');
  const overLimit = await call('/api/shared-reports/prepare', { body: atLimitInput });
  assert.equal(overLimit.status, 413);
  assert.match((await overLimit.json()).error, /Общий размер вложений превышает 250 МиБ/);
  const preparedResponse = await call('/api/shared-reports/prepare', { body: input });
  assert.equal(preparedResponse.status, 200, await preparedResponse.clone().text());
  const prepared = await preparedResponse.json(), { publication } = prepared;
  assert.deepEqual(prepared.uploads, [{ id: file.id, viaServer: true }]);
  const route = '/api/shared-reports/' + publication.id;
  assert.equal((await call(route + '/files/' + file.id, { token: publication.replyToken, session: '' })).status, 401);
  const batch = await call('/api/shared-reports/upload-batch', { body: { publishKey: input.publishKey, files: [{ id: file.id, data: bytes.toString('base64') }] } });
  assert.equal(batch.status, 200, await batch.clone().text()); assert.equal((await batch.json()).results[0].status, 200);
  assert.equal((await call('/api/shared-reports/complete', { body: { publishKey: input.publishKey } })).status, 200);
  assert.deepEqual(Buffer.from(await (await call(route + '/files/' + file.id, { token: publication.replyToken })).arrayBuffer()), bytes);
  const developerFile = { id: 'answer-image', sectionId: 'section', rowId: 'row', name: 'reply.png', type: 'image/png', data: bytes.toString('base64') };
  const uploadReply = await call(route + '/answer-files', { token: publication.replyToken, body: developerFile });
  assert.equal(uploadReply.status, 200, await uploadReply.clone().text()); assert.equal((await uploadReply.json()).file.id, developerFile.id);
  const document = [{ tag: 'p', children: ['Done', { tag: 'attachment', id: developerFile.id }] }];
  const reply = { sectionId: 'section', rowId: 'row', status: 'fixed', comment: 'Done', revision: 0, commentDocument: document };
  assert.equal((await call(route + '/answers', { token: publication.replyToken, body: reply })).status, 200);
  assert.deepEqual(Buffer.from(await (await call(route + '/answer-files/' + developerFile.id, { token: publication.replyToken })).arrayBuffer()), bytes);
  const read = await (await call(route, { token: publication.replyToken })).json();
  assert.equal(read.report.answers[0].status, 'fixed'); assert.deepEqual(read.report.answers[0].commentDocument, document);
  assert.equal(read.report.answerFiles.length, 1);
  const beforeUpdate = readFileSync(logFile, 'utf8').trim().split('\n').map(JSON.parse).filter(x => x.method === 'PUT').length;
  const updateSnapshot = structuredClone(input.snapshot);
  updateSnapshot.title = 'Updated';
  updateSnapshot.sections[0].rows[0].cells.check.attachments = [file.id];
  const update = { ...input, publishKey: randomBytes(32).toString('base64url'), snapshot: updateSnapshot,
    update: { id: publication.id, ownerToken: publication.ownerToken }, reuseFrom: [{ id: publication.id, ownerToken: publication.ownerToken }] };
  assert.equal((await call('/api/shared-reports/prepare', { body: update })).status, 200);
  const updated = await (await call(route, { token: publication.replyToken })).json();
  assert.equal(updated.report.title, 'Updated'); assert.equal(updated.report.answers[0].status, 'fixed'); assert.equal(updated.report.answerFiles.length, 1);
  assert.equal(readFileSync(logFile, 'utf8').trim().split('\n').map(JSON.parse).filter(x => x.method === 'PUT').length, beforeUpdate);
  const expired = 'query-port-session=' + createSessionToken('author@example.test', { env: { AUTH_SECRET: secret }, now: Date.now() - 7 * 86400000 });
  assert.equal((await call(route, { token: publication.replyToken, session: expired })).status, 401);
  assert.equal((await call(route + '/answers', { token: publication.replyToken, body: reply, csrfToken: 'wrong' })).status, 403);
  // A previous reply and its deleted attachment remain private and restorable.
  const answerRoute = route + '/answers', answerFileRoute = route + '/answer-files/' + developerFile.id;
  const replyOptions = { token: publication.replyToken };
  const readOptions = { token: publication.readToken };
  const ownerOptions = { token: publication.ownerToken };
  const point = updated.report.sections[0].rows[0];
  const binding = { sectionId: 'section', rowId: 'row', pointId: point.pointId, pointSnapshotId: point.pointSnapshotId };
  const historyRoute = route + '/answer-history?pointId=' + point.pointId;
  assert.equal((await call(answerRoute, { ...replyOptions, body: { ...binding, revision: 1, status: 'unreviewed', comment: '', commentDocument: [] } })).status, 200);
  assert.equal((await call(answerFileRoute, { ...replyOptions, method: 'DELETE' })).status, 200);
  assert.equal((await call(answerFileRoute, readOptions)).status, 404);
  assert.deepEqual(Buffer.from(await (await call(answerFileRoute, replyOptions)).arrayBuffer()), bytes);
  assert.equal((await call(historyRoute, { ...replyOptions, session: '' })).status, 401);
  assert.equal((await call(historyRoute, readOptions)).status, 403);
  const history = await (await call(historyRoute, replyOptions)).json();
  assert.deepEqual(history.versions.map(version => [version.revision, version.comment]), [[2, ''], [1, 'Done']]);
  assert.equal(history.files.find(item => item.id === developerFile.id)?.available, true);
  const restoreBody = { ...binding, revision: 2, sourceRevision: 1 };
  assert.equal((await call(route + '/restore-answer', { ...replyOptions, body: restoreBody, csrfToken: '' })).status, 403);
  const restored = await call(route + '/restore-answer', { ...replyOptions, body: restoreBody });
  assert.equal(restored.status, 200, await restored.clone().text());
  assert.equal((await restored.json()).answer.revision, 3);
  assert.deepEqual(Buffer.from(await (await call(answerFileRoute, readOptions)).arrayBuffer()), bytes);

  // Replace the point and remove its file from the published snapshot. The
  // original bytes are fetched from the same corporate bucket via the archive.
  const removedSnapshot = { ...input.snapshot, intro: { text: 'Updated context' },
    sections: [{ ...input.snapshot.sections[0], rows: [{ id: 'replacement', number: '1.1', status: 'НЕ ОК', cells: { check: { text: 'Replacement' } } }] }] };
  const removed = { ...update, files: [], snapshot: removedSnapshot, publishKey: randomBytes(32).toString('base64url') };
  assert.equal((await call('/api/shared-reports/prepare', { body: removed })).status, 200);
  const stale = await call(answerRoute, { ...replyOptions, body: { ...binding, revision: 3, status: 'fixed', comment: 'Stale' } });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).errorCode, 'POINT_CONTEXT_CHANGED');
  const archiveRoute = route + '/point-archive';
  assert.equal((await call(archiveRoute, { ...replyOptions, session: expired })).status, 401);
  assert.equal((await call(archiveRoute, readOptions)).status, 403);
  const archive = await (await call(archiveRoute, replyOptions)).json();
  assert.equal(archive.points[0].pointId, point.pointId);
  assert.equal(archive.points[0].snapshot.row.cells.check.text, 'Example');
  const pointFile = route + '/point-files/' + archive.points[0].snapshot.publicationVersionId + '/' + file.id;
  assert.equal((await call(pointFile, { ...replyOptions, session: '' })).status, 401);
  assert.equal((await call(pointFile, readOptions)).status, 404);
  assert.deepEqual(Buffer.from(await (await call(pointFile, replyOptions)).arrayBuffer()), bytes);
  const restorePoint = { pointId: point.pointId, publicationVersionId: archive.publicationVersionId };
  assert.equal((await call(route + '/restore-point', { ...replyOptions, body: restorePoint })).status, 403);
  const coworker = cookie.replace(/query-port-session=[^;]+/, 'query-port-session=' +
    createSessionToken('reader@example.test', { env: { AUTH_SECRET: secret } }));
  assert.equal((await call(route + '/restore-point', { ...ownerOptions, session: coworker, body: restorePoint })).status, 403);
  const restoredPoint = await call(route + '/restore-point', { ...ownerOptions, body: restorePoint });
  assert.equal(restoredPoint.status, 200, await restoredPoint.clone().text());
  const current = await (await call(route, replyOptions)).json();
  assert.ok(current.report.sections[0].rows.some(row => row.pointId === point.pointId));
  assert.deepEqual(Buffer.from(await (await call(route + '/files/' + file.id, readOptions)).arrayBuffer()), bytes);

  // A transient write is retried once for that file without resending the batch.
  const candidates = ['already-saved', 'retry-file', 'resume-file'];
  const retryInput = { ...input, publishKey: randomBytes(32).toString('base64url'),
    files: candidates.map(id => ({ ...file, id })),
    snapshot: { ...input.snapshot, intro: { text: 'Retry', attachments: candidates } } };
  const retryPlan = await (await call('/api/shared-reports/prepare', { body: retryInput })).json();
  assert.equal(retryPlan.publication.attachmentsPending, true);
  const sendFiles = files => call('/api/shared-reports/upload-batch', { body: {
    publishKey: retryInput.publishKey, files: files.map(id => ({ id, data: bytes.toString('base64') })),
  } });
  const result = await sendFiles(candidates);
  assert.equal(result.status, 200);
  const batchResults = await result.json();
  assert.equal(batchResults.ok, true);
  assert.deepEqual(batchResults.results.map(({ status }) => status), [200, 200, 502]);
  const retryPlanAfterFailure = await (await call('/api/shared-reports/prepare', { body: retryInput })).json();
  assert.deepEqual(retryPlanAfterFailure.uploads.map(({ id }) => id), ['resume-file']);
  const resumed = await (await sendFiles(['resume-file'])).json();
  assert.equal(resumed.results[0].status, 200);
  const completed = await (await call('/api/shared-reports/complete', { body: { publishKey: retryInput.publishKey } })).json();
  assert.equal(completed.publication.id, retryPlan.publication.id);
  assert.equal(completed.publication.attachmentsPending, undefined);

  const forbiddenId = 'forbidden-file';
  const forbiddenInput = { ...retryInput, publishKey: randomBytes(32).toString('base64url'),
    files: [{ ...file, id: forbiddenId }],
    snapshot: { ...retryInput.snapshot, intro: { text: 'Denied', attachments: [forbiddenId] } } };
  assert.equal((await call('/api/shared-reports/prepare', { body: forbiddenInput })).status, 200);
  const denied = await (await call('/api/shared-reports/upload-batch', { body: {
    publishKey: forbiddenInput.publishKey, files: [{ id: forbiddenId, data: bytes.toString('base64') }],
  } })).json();
  assert.equal(denied.results[0].status, 502);
  const putAttempts = id => readFileSync(logFile, 'utf8').trim().split('\n').map(JSON.parse)
    .filter(entry => entry.method === 'PUT' && entry.key.endsWith('/' + id)).length;
  assert.deepEqual([...candidates, forbiddenId].map(putAttempts), [1, 2, 3, 1]);
  const directInput = { ...input, batchUploads: false, publishKey: randomBytes(32).toString('base64url') };
  const direct = await (await call('/api/shared-reports/prepare', { body: directInput })).json();
  assert.equal(direct.serverUploadFallback, true);
  assert.match(direct.uploads[0].url, /shared-report-uploads/);
  const fallback = csrfToken => fetch(origin + '/api/shared-reports/upload-file', {
    method: 'POST', headers: { Cookie: cookie, Origin: origin, 'X-QA-CSRF-Token': csrfToken,
      'Content-Type': 'application/octet-stream', 'X-QA-Report-Publish-Key': directInput.publishKey, 'X-QA-Report-File-Id': file.id },
    body: bytes,
  });
  assert.equal((await fallback('wrong')).status, 403);
  const fallbackResponse = await fallback(csrf);
  assert.equal(fallbackResponse.status, 200, await fallbackResponse.clone().text());
  assert.deepEqual((await fallbackResponse.json()).results, [{ id: file.id, status: 200 }]);
  const directDone = await (await call('/api/shared-reports/complete', { body: { publishKey: directInput.publishKey } })).json();
  assert.equal(directDone.publication.id, direct.publication.id);
  assert.equal((await call(route, { token: publication.ownerToken, method: 'DELETE' })).status, 200);
  assert.equal((await call(route, { token: publication.replyToken })).status, 404);
  assert.equal((await call(archiveRoute, replyOptions)).status, 404);
  assert.equal((await call(pointFile, replyOptions)).status, 404);
  assert.equal((await call(route + '/answer-files/' + developerFile.id, { token: publication.replyToken })).status, 404);
  // The advertised raw batch budget must leave room for Base64 and JSON.
  // Three valid 20 MiB files must be split before they reach the 72 MiB request limit.
  const largeFiles = Array.from({ length: 3 }, (_, index) => ({ ...file, id: `large-${index}`, size: 20 * 1024 * 1024 }));
  const large = await (await call('/api/shared-reports/prepare', { body: { ...input,
    publishKey: randomBytes(32).toString('base64url'), files: largeFiles,
    snapshot: { ...input.snapshot, intro: { text: 'Batch limits', attachments: largeFiles.map(item => item.id) } },
  } })).json();
  assert.equal(large.uploads.length, 3); assert.ok(large.uploads.every(item => item.viaServer));
  assert.ok(large.batchUploadBytes >= largeFiles[0].size);
  assert.ok(Math.ceil(large.batchUploadBytes / 3) * 4 + 8192 < 72 * 1024 * 1024);
  assert.ok(large.batchUploadBytes < largeFiles.reduce((sum, item) => sum + item.size, 0));
  const operations = readFileSync(logFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(operations.length >= 5); assert.ok(operations.every(x => x.valid));
  assert.ok(operations.every(x => x.key.startsWith('/corporate-fixture-bucket/shared-reports/') || x.key.startsWith('/corporate-fixture-bucket/shared-report-uploads/')));
});
