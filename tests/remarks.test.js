const test = require('node:test');
const assert = require('node:assert/strict');
const numbering = require('../checklist-numbering');
const remarks = require('../remarks');
const reportFile = require('../report-file');

function fixture() {
  const row = id => ({ id, status: 'OK', cells: { check: 'Проверка ' + id } });
  return {
    schemaVersion: 3, environment: 'STAGE', overallStatus: 'НЕ ОК', intro: '', issueUrl: '', numberingMode: 'hierarchical',
    sections: [{ id: 'section', title: 'Вход', columns: [{ id: 'check', title: 'Проверка' }], rows: [row('a'), row('b')] }],
    remarks: ['', 'row:b', 'section:section', 'row:a', 'row:a'].map((ref, i) => ({
      ref, id: String(i), text: 'Замечание ' + i, state: i === 2 ? 'closed' : 'new', bundle: 'local-only', secret: 'private',
    })),
  };
}
const references = doc => remarks.references(doc, numbering, String);

test('remarks follow checklist order and IDs, including two for one row and detached notes', () => {
  const doc = fixture();
  const sorted = options => remarks.filter(doc.remarks, references(doc), options).map(n => n.id);
  assert.deepEqual(sorted(), ['2', '3', '4', '1', '0']);
  assert.deepEqual(sorted({ ref: 'row:a', order: 'recent' }), ['4', '3']);
  assert.deepEqual(sorted({ state: 'closed' }), ['2']);
  assert.deepEqual(sorted({ search: 'проВЕРка B' }), ['1']);
  assert.deepEqual(sorted({ ref: '' }), ['0']);
  doc.sections[0].rows.reverse();
  assert.deepEqual(sorted(), ['2', '1', '3', '4', '0']);
  assert.equal(references(doc).get('row:a').number, '1.2');
  doc.sections[0].rows.pop();
  doc.remarks = remarks.normalize(doc.remarks, doc.sections);
  assert.deepEqual(sorted({ ref: '' }), ['0', '3', '4']);
  assert.equal(doc.remarks[0].bundle, 'local-only');
  assert.ok(remarks.normalize(doc.remarks, []).every(n => !n.ref));
});

test('portable reports retain remarks and evidence, excluding local history and other metadata', () => {
  const doc = fixture();
  doc.remarkSource = 'local-only';
  doc.remarks[0].severity = 'unknown';
  doc.remarks[1].severity = 'critical';
  doc.remarks[1].evidence = '<img src="data:image/png;base64,YQ==">';
  const saved = reportFile.documentFields(doc);
  assert.deepEqual(saved.remarks, remarks.normalize(doc.remarks, doc.sections, true));
  assert.equal(saved.remarks[1].evidence, doc.remarks[1].evidence);
  assert.deepEqual(saved.remarks.map(item => item.severity), ['medium', 'critical', 'medium', 'medium', 'medium']);
  assert.deepEqual(remarks.filter(doc.remarks, references(doc), { severity: 'critical' }).map(item => item.id), ['1']);
  assert.doesNotMatch(JSON.stringify(saved), /local-only|private/);
  doc.remarks.push(doc.remarks[0]);
  assert.throws(() => reportFile.documentFields(doc), /замечание/);
  delete doc.remarks;
  assert.ok(!('remarks' in reportFile.documentFields(doc)));
});

test('handoff includes only selected content and escapes plain text in editor and HTML', () => {
  const doc = fixture();
  const selected = { ...doc.remarks[1], text: '<script>text</script>', details: 'Шаги\nЕщё', severity: 'blocker', evidence: 'file' };
  const rows = remarks.selection([selected], references(doc), { files: false, context: false, assignee: 'Тест' }, () => assert.fail());
  assert.doesNotMatch(remarks.plain(rows), /Вход|Проверка|Замечание 0/);
  assert.match(remarks.plain(rows), /Уровень — Блокирующий/);
  assert.match(remarks.plain(rows), /Исполнитель — Тест/);
  const section = remarks.asSection(rows, () => 'id', () => assert.fail());
  assert.equal(section.rows.length, 1);
  assert.equal(section.rows[0].status, 'НЕ ОК');
  assert.match(section.rows[0].cells.check, /&lt;script&gt;.*Шаги<br>Ещё/);
  assert.match(section.rows[0].cells.check, /Уровень — Блокирующий/);
  const withFiles = remarks.selection([selected], references(doc), { context: true, files: true },
    () => [{ type: 'text/plain', dataUrl: 'data:text/plain;base64,YQ==', name: 'demo.txt' }]);
  const html = remarks.html(withFiles, 'Демо');
  assert.match(html, /Вход \/ 1\.2 · Проверка b/);
  assert.match(html, /download="demo.txt"/);
  assert.doesNotMatch(html, /<script>|Проверка a|local-only|private/);
});

test('retests apply to individual remarks by publication and round, with manual review of conflicts', () => {
  const doc = fixture();
  const report = { id: 'a'.repeat(32), workflow: { round: 2 }, sections: [{ rows: [
    ...doc.remarks.map(item => ({ id: 'rm-' + item.id, status: 'Новое', cells: { check: { text: item.text } } })),
    { id: 'rm-deleted', cells: { check: { text: 'Удалено' } } },
  ] }] };
  doc.remarks[0].text = 'Изменено';
  doc.remarks[3].retests = [{ publication: report.id, round: 2 }];
  doc.remarks[4].retests = [{ publication: 'b'.repeat(32), round: 2 }];
  const results = ['OK', 'НЕ ПРОВЕРЕНО', 'НЕ ОК', 'OK', 'OK', 'OK'].map((status, i) =>
    ({ status, rowId: 'rm-' + (i === 5 ? 'deleted' : i), sectionId: 'qa-remarks' }));
  const { changes, skipped } = remarks.retestPlan(doc, report, results);
  assert.deepEqual(skipped, ['Удалено']);
  assert.deepEqual(changes.map(({ item, state, changed }) => [item.id, state, changed]), [
    ['0', 'closed', true], ['2', 'sent', true], ['4', 'closed', true],
  ]);
  assert.equal(doc.remarks[4].state, 'new');
});
