const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { createReportSharing } = require("../report-sharing");
const Retest = require("../retest");

const key = () => randomBytes(32).toString("base64url");
function sharingFixture(t, db = new DatabaseSync(":memory:")) {
  t.after(() => db.close());
  const origin = "https://qa.example.test";
  const objects = new Map();
  const service = createReportSharing({ getDb: () => db, readJson: async req => req.body,
    sendJson: (res, status, data) => Object.assign(res, { status, data }), requestOrigin: () => origin,
    configPath: "fixture", publisherIdentity: req => ({ id: req.user }),
    answerProfile: req => req.user ? { firstName: "Анна", lastName: "Иванова", email: "private@example.test" } : null,
    storageLoader: () => ({ activeBucketId: "test", hasBucket: () => true,
      put: async (key, data) => objects.set(key, data), remove: async file => objects.delete(file.key),
      get: async file => { if (!objects.has(file.key)) throw new Error("missing"); return { body: null }; } }) });
  async function call(path, body, token, user, round = 1, method = body === undefined ? "GET" : "POST", workflowRevision) {
    const url = "/api/shared-reports" + path;
    const req = { url, method, user, body,
      headers: { origin, authorization: "Bearer " + (token || ""), "x-qa-report-round": String(round), "content-type": "application/json",
        ...(workflowRevision !== undefined && { "x-qa-report-workflow-revision": String(workflowRevision) }) } };
    const res = { setHeader() {}, writeHead(status) { this.status = status; }, end() {} };
    try { await service(req, res, url.split("?")[0]); return res; } catch (error) { return { status: error.status, error: error.message }; }
  }
  return call;
}

test("one publication keeps each round, rejects stale edits and only accepts retest results from its signed-in creator", async t => {
  const call = sharingFixture(t);
  const owner = "publisher", outsider = "other";
  const rows = ["issue", "also", "untouched"].map(id => ({ id, number: id, status: id === "issue" || id === "untouched" ? "НЕ ОК" : "OK", cells: { check: { text: id } } }));
  const snapshot = { title: "Filters", defaultStatuses: ["НЕ ОК"], sections: [{ id: "s", columns: [{ id: "check", label: "Проверка" }], rows }] };
  const input = { files: [], reportId: "abcd1234", snapshot };
  const p = (await call("", { ...input, publishKey: key() }, null, owner)).data.publication;
  const url = "/" + p.id;
  const post = (action, body, token = p.replyToken, user, round) => call(url + "/" + action, body, token, user, round);
  const read = (query = "", token = p.replyToken, user) => call(url + query, undefined, token, user).then(r => r.data.report);
  const answer = { sectionId: "s", rowId: "issue", status: "fixed", revision: 0, comment: "Dev note" };
  const signedAnswer = await post("answers", { ...answer, authorName: "Имя из запроса" }, p.replyToken, outsider);
  assert.equal(signedAnswer.status, 200);
  assert.equal(signedAnswer.data.answer.authorName, "Анна Иванова");
  const guest = await post("answers", { ...answer, rowId: "also", authorName: "Имя из запроса", status: "unreviewed", comment: "" });
  assert.equal(guest.status, 200);
  assert.equal(guest.data.answer.authorName, undefined);
  const file = { sectionId: "s", rowId: "issue", id: "proof", type: "text/plain", name: "proof.txt", data: "eA==" };
  const uploaded = await post("answer-files", file, p.replyToken, outsider);
  assert.equal(uploaded.status, 200, uploaded.error);
  assert.equal((await post("close-corrections", {}, p.readToken, outsider)).status, 403);
  assert.equal((await post("close-corrections", {})).status, 200);
  const closed = await read("", p.readToken, owner);
  assert.equal(closed.answers.find(item => item.rowId === "issue").authorName, "Анна Иванова");
  assert.equal(closed.answerFiles[0].authorName, "Анна Иванова");
  assert.doesNotMatch(JSON.stringify(closed), /private@example.test|Имя из запроса/);
  assert.equal(closed.workflow.author, true);
  assert.equal(closed.workflow.phase, "ready");
  assert.deepEqual(closed.workflow.required, [["s", "issue"], ["s", "untouched"]]);
  assert.deepEqual(closed.defaultStatuses, ["НЕ ОК"]);
  assert.equal(closed.canReply, false);
  assert.equal((await post("answers", { ...answer, revision: 1 })).status, 409);
  const result = { ...answer, status: "ПОЧТИ ОК", comment: "QA note" };
  assert.equal((await post("retest-result", result, p.ownerToken, outsider)).status, 403);
  assert.equal((await post("retest-result", result, p.readToken, owner)).status, 409);
  for (const actor of [undefined, outsider]) assert.equal((await post("start-retest", {}, p.ownerToken, actor)).status, 403);
  assert.equal((await post("start-retest", {}, p.readToken, owner)).status, 200);
  assert.equal((await read("", p.readToken, owner)).workflow.phase, "retest");
  assert.equal((await post("finish-retest", { revision: 1 }, p.readToken, owner)).status, 409);
  assert.equal((await post("retest-result", result, p.readToken, owner)).status, 200);
  assert.equal((await post("retest-result", result, p.readToken, owner)).status, 409);
  assert.equal((await post("retest-result", { ...result, rowId: "also", status: "НЕ ОК" }, p.readToken, owner)).status, 200);
  assert.equal((await post("finish-retest", { revision: 1 }, p.readToken, owner)).status, 409);
  assert.equal((await post("finish-retest", { revision: 2, outcome: "qualified" }, p.readToken, owner)).status, 409);
  const review = await read();
  assert.deepEqual(Retest.review(review.workflow).pending, [["s", "untouched"]]);
  assert.equal((await post("finish-retest", { revision: 2, outcome: "passed" }, p.readToken, owner)).status, 200);
  assert.equal((await read()).workflow.outcome, "passed");
  assert.equal((await post("retest-result", { ...result, revision: 1 }, p.readToken, owner)).status, 409);
  const next = { ...input, publishKey: key(), update: { id: p.id, ownerToken: p.ownerToken, nextRound: 2 } };
  const updated = await call("/prepare", next, null, owner);
  assert.equal(updated.status, 200, updated.error);
  assert.equal(updated.data.publication.id, p.id);
  const current = await read();
  assert.equal(current.workflow.round, 2);
  assert.equal(current.workflow.phase, "corrections");
  assert.equal(current.answers[0].comment, "");
  assert.equal(current.answers[0].authorName, undefined);
  assert.equal(current.workflow.results.length, 0);
  assert.equal(current.answerFiles.length, 0);
  assert.equal((await call(url + "/answer-files/proof", undefined, p.replyToken, outsider, 2, "DELETE")).status, 200);
  assert.equal((await call(url + "/answer-files/proof?round=1", undefined, p.readToken, outsider)).status, 200);
  const history = await read("?round=1");
  assert.equal(history.canReply, false);
  assert.equal(history.workflow.archived, true);
  assert.equal(history.workflow.editorPath, undefined);
  assert.equal((await read("?round=1", p.ownerToken, outsider)).workflow.editorPath, undefined);
  const ownerHistory = await read("?round=1", p.readToken, owner);
  assert.equal(ownerHistory.workflow.editorPath, "/report/" + input.reportId);
  assert.equal(ownerHistory.workflow.author, false);
  assert.equal(ownerHistory.workflow.canClose, false);
  assert.equal(history.answers[0].comment, "Dev note");
  assert.equal(history.answers[0].authorName, "Анна Иванова");
  assert.equal(current.workflow.history.find(point => point.rowId === "issue").rounds[0].entries
    .find(entry => entry.role === "developer").authorName, "Анна Иванова");
  assert.equal(history.workflow.results.length, 2);
  assert.deepEqual(current.workflow.history.find(point => point.rowId === "issue").rounds.map(round => round.round), [1]);
  assert.equal((await post("answers", { ...answer, revision: current.answers[0].revision })).status, 409);
  assert.equal((await post("answers", { ...answer, revision: current.answers[0].revision }, p.replyToken, outsider, 2)).status, 200);
  assert.equal((await post("close-corrections", {}, p.readToken, owner, 2)).status, 200);
  for (const actor of [undefined, outsider]) {
    assert.equal((await post("return-to-corrections", { revision: 0 }, p.ownerToken, actor, 2)).status, 403);
    assert.equal((await post("retest-result", result, p.replyToken, actor, 2)).status, 403);
    assert.equal((await post("finish-retest", { revision: 0 }, p.replyToken, actor, 2)).status, 403);
    assert.equal((await read("", p.replyToken, actor)).workflow.author, false);
  }
  assert.equal((await post("start-retest", {}, p.readToken, owner, 2)).status, 200);
  assert.equal((await post("retest-result", { ...result, rowId: "also", status: "OK" }, p.readToken, owner, 2)).status, 200);
  assert.equal((await post("return-to-corrections", { revision: 0 }, p.readToken, owner, 2)).status, 409);
  assert.equal((await post("return-to-corrections", { revision: 1 }, p.readToken, owner, 2)).status, 200);
  assert.equal((await post("return-to-corrections", { revision: 1 }, p.readToken, owner, 2)).status, 409);
  const returned = await read();
  assert.equal(returned.canReply, true);
  assert.equal(returned.workflow.round, 3);
  assert.deepEqual(returned.workflow.handoff.corrections, [["s", "issue"], ["s", "untouched"]]);
  assert.deepEqual(returned.workflow.handoff.pending, [["s", "issue"], ["s", "untouched"]]);
  assert.equal((await post("answers", { ...answer, rowId: "also" }, p.replyToken, outsider, 3)).status, 409);
  assert.equal(returned.workflow.handoff.points[0].comment, "QA note");
  const secondRound = await read("?round=2");
  assert.ok(secondRound.workflow.returnedAt);
  assert.deepEqual(secondRound.workflow.history.find(point => point.rowId === "issue").rounds.map(round => round.round), [1]);
  assert.equal((await post("close-corrections", {}, p.replyToken, outsider, 3)).status, 200);
  assert.deepEqual((await read()).workflow.required, [["s", "issue"], ["s", "untouched"]]);
  assert.equal((await post("start-retest", {}, p.readToken, owner, 3)).status, 200);
  assert.equal((await post("retest-result", { ...result, status: "OK" }, p.readToken, owner, 3)).status, 200);
  assert.equal((await post("finish-retest", { revision: 1 }, p.readToken, owner, 3)).status, 200);
  const final = await read();
  assert.deepEqual(Retest.effectiveResults(final.workflow, final.answers).map(point => point.rowId).sort(), ["also", "issue"]);
  assert.deepEqual(final.workflow.history.find(point => point.rowId === "issue").rounds.map(round => round.round), [1, 2]);
  assert.equal((await read("?round=1")).answers[0].revision, 1);
  assert.equal((await call(url, undefined, p.ownerToken, owner, 2, "DELETE")).status, 200);
  assert.equal((await call(url + "?round=1", undefined, p.readToken, outsider)).status, 404);
});

test("undoing a handoff restores editable replies and retest results on the same report", async t => {
  const call = sharingFixture(t);
  const author = "publisher";
  const snapshot = { sections: [{ id: "s", columns: [{ id: "check", label: "Проверка" }],
    rows: [{ id: "issue", status: "НЕ ОК", cells: { check: { text: "Проверка" } } }] }] };
  const { data: { publication: p } } = await call("", { snapshot, files: [], publishKey: key() }, null, author);
  const url = "/" + p.id;
  const read = async (token = p.replyToken, user = author, query = "") => (await call(url + query, undefined, token, user)).data.report;
  const post = (action, body = {}, { token = p.replyToken, user = author, round = 1, revision } = {}) =>
    call(url + "/" + action, body, token, user, round, "POST", revision);
  const developer = { user: "developer" };
  const reader = { ...developer, token: p.readToken };
  const fields = { sectionId: "s", rowId: "issue" };
  const file = { ...fields, name: "Proof.txt", type: "text/plain", data: "eA==" };
  const developerComment = ["Dev note", { tag: "attachment", id: "dev-proof" }];
  const qaComment = ["QA note", { tag: "attachment", id: "qa-proof" }];

  assert.equal((await post("answer-files", { ...file, id: "dev-proof" }, developer)).status, 200);
  const answer = { ...fields, status: "fixed", comment: "Dev note", commentDocument: developerComment, revision: 0 };
  assert.equal((await post("answers", answer, developer)).status, 200);
  assert.equal((await post("close-corrections", {}, developer)).status, 200);
  const ready = await read(p.replyToken, developer.user);
  const toCorrections = { at: ready.workflow.undoHandoff.at, edition: ready.edition.version };
  assert.equal((await read(p.readToken, developer.user)).workflow.undoHandoff, undefined);
  assert.equal((await post("undo-handoff", toCorrections, reader)).status, 403);
  assert.equal((await post("undo-handoff", toCorrections, { ...developer, revision: 0 })).status, 200);
  assert.equal((await post("close-corrections", {}, { ...developer, revision: 0 })).status, 409);
  const open = await read(p.replyToken, developer.user);
  assert.equal(open.workflow.phase, "corrections");
  assert.deepEqual(open.answers[0].commentDocument, developerComment);
  assert.equal(open.answerFiles[0].id, "dev-proof");
  assert.equal((await post("answers", { ...answer, revision: open.answers[0].revision, comment: "Edited developer note" }, developer)).status, 200);

  for (const action of ["close-corrections", "start-retest"]) assert.equal((await post(action)).status, 200);
  assert.equal((await post("undo-handoff", toCorrections)).status, 409);
  assert.equal((await post("retest-files", { ...file, id: "qa-proof" })).status, 200);
  const result = { ...fields, status: "НЕ ОК", comment: "QA note", commentDocument: qaComment, revision: 0 };
  assert.equal((await post("retest-result", result)).status, 200);
  assert.equal((await post("return-to-corrections", { revision: 1 })).status, 200);
  const next = await read();
  const toRetest = { at: next.workflow.undoHandoff.at, edition: next.edition.version };
  assert.equal((await read(p.replyToken, developer.user)).workflow.undoHandoff, undefined);
  assert.equal((await read(p.replyToken, author, "?round=1")).workflow.undoHandoff, undefined);
  assert.equal((await post("undo-handoff", toRetest, { ...developer, round: 2 })).status, 403);
  assert.equal((await post("undo-handoff", toRetest, { round: 2, revision: 1 })).status, 200);
  assert.equal((await post("undo-handoff", toRetest, { round: 2, revision: 1 })).status, 409);
  const resumed = await read();
  assert.equal(resumed.workflow.phase, "retest");
  assert.deepEqual(resumed.workflow.rounds, [1]);
  assert.equal(resumed.answers[0].comment, "Edited developer note");
  assert.equal(resumed.answers[0].authorName, "Анна Иванова");
  assert.deepEqual(resumed.answers[0].commentDocument, developerComment);
  assert.equal(resumed.answerFiles[0].id, "dev-proof");
  assert.deepEqual(resumed.workflow.results[0].commentDocument, qaComment);
  assert.equal(resumed.workflow.files[0].id, "qa-proof");
  assert.equal((await call(url + "/retest-files/qa-proof", undefined, p.readToken, author)).status, 200);
  const edit = { ...result, revision: resumed.workflow.results[0].revision, comment: "Edited QA note" };
  assert.equal((await post("retest-result", edit, { revision: 1 })).status, 409);
  assert.equal((await post("retest-result", edit, { revision: 2 })).status, 200);

  assert.equal((await post("return-to-corrections", { revision: edit.revision + 1 })).status, 200);
  const openedAgain = await read();
  const nextUndo = { at: openedAgain.workflow.undoHandoff.at, edition: openedAgain.edition.version };
  assert.equal((await post("answers", { ...fields, status: "fixed", revision: openedAgain.answers[0].revision, comment: "New reply" },
    { ...developer, round: 2 })).status, 200);
  assert.equal((await read()).workflow.undoHandoff, undefined);
  assert.equal((await post("undo-handoff", nextUndo, { round: 2 })).status, 409);
  assert.equal((await read()).answers[0].comment, "New reply");
});

test("the author can reopen a finished retest on the same link and work on a previously passed point", async t => {
  const call = sharingFixture(t);
  const author = "author";
  const rows = [["verified", "НЕ ОК"], ["pending", "НЕ ОК"], ["passed", "OK"]].map(([id, status]) =>
    ({ id, status, cells: { check: { text: id } } }));
  const snapshot = { defaultStatuses: ["НЕ ОК"], sections: [{ id: "s", columns: [{ id: "check", label: "Проверка" }], rows }] };
  const { data: { publication: pub } } = await call("", { snapshot, files: [], publishKey: key() }, null, author);
  const url = "/" + pub.id;
  const post = (action, body, user = author, round = 1) => call(url + "/" + action, body, pub.replyToken, user, round);
  const read = async (query = "") => (await call(url + query, undefined, pub.replyToken, author)).data.report;

  for (const action of ["close-corrections", "start-retest"]) assert.equal((await post(action, {})).status, 200);
  for (const rowId of ["verified", "passed"]) {
    const body = { sectionId: "s", rowId, status: "OK", revision: 0, comment: "Проверено" };
    assert.equal((await post("retest-result", body)).status, 200);
  }
  const reopen = { reopenFinished: true, revision: 2, edition: (await read()).edition.version };
  assert.equal((await post("return-to-corrections", reopen)).status, 409);
  assert.equal((await post("finish-retest", { revision: 2, outcome: "passed" })).status, 200);
  const finished = (await read()).workflow;
  assert.equal((await post("return-to-corrections", reopen, "other")).status, 403);
  assert.equal((await post("return-to-corrections", { revision: 2 })).status, 409);
  assert.equal((await post("return-to-corrections", { ...reopen, revision: 1 })).status, 409);
  assert.equal((await post("return-to-corrections", reopen)).status, 200);
  assert.equal((await post("return-to-corrections", reopen)).status, 409);

  const current = await read();
  assert.equal(current.workflow.phase, "corrections");
  assert.equal(current.workflow.round, 2);
  assert.equal(current.canReply, true);
  assert.deepEqual(current.workflow.results, []);
  assert.deepEqual(current.workflow.handoff.pending, [["s", "pending"]]);
  assert.deepEqual(Retest.effectiveResults(current.workflow, current.answers).map(result => result.rowId).sort(), ["passed", "verified"]);
  assert.equal(current.workflow.history.find(point => point.rowId === "passed").rounds[0].round, 1);
  const archived = (await read("?round=1")).workflow;
  assert.equal(archived.archived, true);
  assert.equal(archived.phase, "finished");
  assert.equal(archived.finishedAt, finished.finishedAt);
  assert.equal(archived.outcome, "passed");
  assert.ok(archived.returnedAt);
  assert.deepEqual(archived.results, finished.results);

  const answer = { sectionId: "s", rowId: "passed", status: "fixed", revision: 0, comment: "Исправлено повторно" };
  assert.equal((await post("answers", answer, author, 2)).status, 200);
  assert.equal((await post("close-corrections", {}, author, 2)).status, 200);
  assert.deepEqual((await read()).workflow.required, [["s", "pending"], ["s", "passed"]]);
});

test("new checklist points join the current round without changing prior results or archived rounds", async t => {
  const call = sharingFixture(t);
  const owner = "publisher";
  const point = (id, number, status = "НЕ ПРОВЕРЕНО") => ({ id, number, status, cells: { check: { text: id } } });
  const snapshot = { defaultStatuses: ["НЕ ОК"], sections: [{ id: "s", columns: [{ id: "check", label: "Проверка" }],
    rows: [point("issue", "1.1", "НЕ ОК"), point("old-unchecked", "1.2"), point("old-ok", "1.3", "OK")] }] };
  const p = (await call("", { snapshot, files: [], publishKey: key() }, null, owner)).data.publication;
  const url = "/" + p.id;
  const read = async (round = "") => (await call(url + round, undefined, p.readToken, owner)).data.report;
  const post = (action, body = {}, round = 1) => call(url + "/" + action, body, p.replyToken, owner, round);
  const add = (snapshot, { round = 1, additionsOnly = true, user = owner, publishKey = key(), files = [] } = {}) =>
    call("/prepare", { snapshot, files, publishKey, update: { id: p.id, ownerToken: p.ownerToken, round, additionsOnly } }, null, user);

  for (const action of ["close-corrections", "start-retest"]) assert.equal((await post(action)).status, 200);
  const result = (rowId, status) => ({ sectionId: "s", rowId, status, revision: 0, comment: "" });
  assert.equal((await post("retest-result", result("issue", "OK"))).status, 200);
  const original = await read();
  const first = structuredClone(snapshot);
  first.sections[0].rows.splice(1, 0, point("during-retest", "1.2"));
  first.sections[0].rows[2].number = "1.3";
  first.sections[0].rows[3].number = "1.4";
  const edited = structuredClone(first);
  edited.sections[0].rows[0].cells.check.text = "changed";
  assert.equal((await add(edited)).status, 400);
  assert.equal((await add(first, { user: "other" })).status, 403);
  assert.equal((await add(first, { additionsOnly: false })).status, 409);
  const attempt = key();
  const added = await add(first, { publishKey: attempt });
  assert.equal(added.status, 200, added.error);
  assert.equal(added.data.publication.id, p.id);
  assert.equal((await add(first, { publishKey: attempt })).status, 200);
  assert.equal((await post("finish-retest", { revision: 1, edition: original.edition.version })).status, 409);
  const firstRetest = await read();
  assert.deepEqual(firstRetest.workflow.additions, [["s", "during-retest"]]);
  assert.deepEqual(firstRetest.workflow.addedAfterClose, firstRetest.workflow.additions);
  assert.deepEqual(firstRetest.workflow.required, [["s", "issue"], ["s", "during-retest"]]);
  assert.deepEqual(firstRetest.workflow.results, original.workflow.results);
  assert.equal((await post("retest-result", result("during-retest", "НЕ ОК"))).status, 200);
  assert.equal((await post("return-to-corrections", { revision: 2 })).status, 200);

  const second = structuredClone(first);
  second.sections[0].rows.push(point("during-corrections", "1.5"));
  assert.equal((await add(second, { round: 2, additionsOnly: false })).status, 200);
  assert.deepEqual((await read()).workflow.handoff.corrections, [["s", "during-retest"], ["s", "during-corrections"]]);
  const answer = { sectionId: "s", rowId: "during-corrections", status: "fixed", revision: 0, comment: "New point" };
  assert.equal((await post("answers", answer, 2)).status, 200);
  assert.equal((await post("answers", { ...answer, rowId: "old-ok" }, 2)).status, 409);
  for (const action of ["close-corrections", "start-retest"]) assert.equal((await post(action, {}, 2)).status, 200);
  const third = structuredClone(second);
  third.sections[0].rows.push(point("during-second-retest", "1.6"));
  assert.equal((await add(third, { round: 2 })).status, 200);
  const current = await read();
  assert.deepEqual(current.workflow.required, [["s", "during-retest"], ["s", "during-corrections"], ["s", "during-second-retest"]]);
  assert.deepEqual(current.workflow.addedAfterClose, [["s", "during-second-retest"]]);
  assert.equal((await post("retest-result", result("during-second-retest", "OK"), 2)).status, 200);
  assert.deepEqual((await read("?round=1")).sections[0].rows.map(row => row.id),
    ["issue", "during-retest", "old-unchecked", "old-ok"]);
});

test("untouched checklist additions already marked OK stay outside repeat corrections, including saved handoffs", async t => {
  const db = new DatabaseSync(":memory:");
  const call = sharingFixture(t, db);
  const owner = "publisher";
  const point = (id, status) => ({ id, status, cells: { check: { text: id } } });
  const rows = [point("issue", "НЕ ОК"), point("original-ok", "OK")];
  const snapshot = { defaultStatuses: ["НЕ ОК"], sections: [{ id: "s", columns: [{ id: "check", label: "Проверка" }], rows }] };
  const pub = (await call("", { snapshot, files: [], publishKey: key() }, null, owner)).data.publication;
  const url = "/" + pub.id;
  const post = async (action, body = {}, round = 1, status = 200) => {
    const response = await call(url + "/" + action, body, pub.replyToken, owner, round);
    assert.equal(response.status, status, response.error);
  };
  const read = async (query = "") => (await call(url + query, undefined, pub.readToken, owner)).data.report;
  rows.push(point("added-ok", "OK"), point("added-ok-cyrillic", "ОК"), point("failed-retest", "ОК"),
    point("comment-only", "OK"), point("replied", "OK"), point("added-unchecked", "НЕ ПРОВЕРЕНО"));
  const update = await call("/prepare", { snapshot, files: [], publishKey: key(),
    update: { id: pub.id, ownerToken: pub.ownerToken, round: 1 } }, null, owner);
  assert.equal(update.status, 200, update.error);
  const reply = { sectionId: "s", rowId: "replied", status: "fixed", revision: 0, comment: "" };
  await post("answers", reply);
  await post("close-corrections");
  await post("start-retest");
  await post("retest-result", { sectionId: "s", rowId: "issue", status: "НЕ ОК", revision: 0, comment: "" });
  await post("retest-result", { sectionId: "s", rowId: "failed-retest", status: "НЕ ОК", revision: 0, comment: "" });
  await post("retest-result", { sectionId: "s", rowId: "comment-only", status: "", revision: 0, comment: "Check the missing evidence" });
  await post("return-to-corrections", { revision: 3 });

  const current = await read();
  const expected = ["issue", "failed-retest", "comment-only", "replied", "added-unchecked"].map(id => ["s", id]);
  assert.deepEqual(current.workflow.handoff.corrections, expected);
  const archived = await read("?round=1");
  assert.ok(archived.workflow.required.some(([, id]) => id === "added-ok"));
  assert.deepEqual(current.sections[0].rows.map(row => row.status), rows.map(row => row.status));
  await post("answers", { ...reply, rowId: "added-ok" }, 2, 409);

  const { correctionsReviewed, ...oldHandoff } = current.workflow.handoff;
  oldHandoff.corrections = [...expected, ["s", "added-ok"], ["s", "added-ok-cyrillic"]];
  const storeHandoff = handoff => db.prepare("UPDATE shared_publications SET retest_handoff=? WHERE id=?")
    .run(JSON.stringify(handoff), pub.id);
  storeHandoff(oldHandoff);
  assert.deepEqual((await read()).workflow.handoff.corrections, expected);
  assert.deepEqual(await read("?round=1"), archived);
  await post("answers", { ...reply, rowId: "added-ok" }, 2, 409);

  const all = rows.map(row => ["s", row.id]);
  storeHandoff({ ...oldHandoff, corrections: all });
  assert.deepEqual((await read()).workflow.handoff.corrections, all);
  storeHandoff(oldHandoff);
  await post("include-all-corrections", {}, 2);
  assert.deepEqual((await read()).workflow.handoff.corrections, all);
  await post("close-corrections", {}, 2);
  assert.deepEqual((await read()).workflow.required, all);
});

test("a comment and attachment without a status stay pending and are retained in the retest archive", async t => {
  const call = sharingFixture(t);
  const owner = "publisher";
  const rows = ["issue", "other"].map(id => ({ id, number: id, status: "НЕ ОК", cells: { check: { text: id } } }));
  const snapshot = { sections: [{ id: "s", columns: [{ id: "check", label: "Проверка" }], rows }] };
  const pub = (await call("", { files: [], snapshot, publishKey: key() }, null, owner)).data.publication;
  const url = "/" + pub.id;
  const post = (path, body, user = owner) => call(url + "/" + path, body, pub.replyToken, user);
  const file = { sectionId: "s", rowId: "issue", id: "test-output", type: "text/plain", name: "output.txt", data: "eA==" };
  assert.equal((await post("retest-files", file)).status, 409);
  for (const action of ["close-corrections", "start-retest"]) assert.equal((await post(action, {})).status, 200);
  assert.equal((await post("retest-files", file, "other")).status, 403);
  const uploaded = await post("retest-files", file);
  assert.equal(uploaded.status, 200, uploaded.error);
  assert.equal(uploaded.data.file.retestRound, 1);
  const result = { sectionId: "s", rowId: "issue", status: "", revision: 0, comment: "QA note",
    commentDocument: ["QA note", { tag: "attachment", id: file.id }] };
  assert.equal((await post("retest-result", { ...result, rowId: "other" })).status, 400);
  assert.equal((await post("retest-result", result)).status, 200);
  assert.equal((await post("retest-result", result)).status, 409);
  const report = (await call(url, undefined, pub.readToken)).data.report;
  assert.equal(report.workflow.results[0].status, "");
  assert.equal(report.workflow.files.length, 1);
  assert.equal(report.answerFiles.length, 0);
  assert.deepEqual(Retest.review(report.workflow).pending, [["s", "issue"], ["s", "other"]]);
  assert.deepEqual(Retest.effectiveResults(report.workflow, report.answers), []);
  assert.equal((await call(url + "/answer-files/" + file.id, undefined, pub.replyToken)).status, 404);
  assert.equal((await call(url + "/retest-files/" + file.id, undefined, pub.readToken)).status, 200);
  assert.equal((await call(url + "/retest-files/" + file.id, undefined, pub.replyToken, "other", 1, "DELETE")).status, 403);
  assert.equal((await post("return-to-corrections", { revision: 1 })).status, 200);
  const returned = (await call(url, undefined, pub.readToken)).data.report;
  const tester = returned.workflow.history[0].rounds[0].entries.find(entry => entry.role === "tester");
  assert.deepEqual(tester.commentDocument, result.commentDocument);
  assert.equal(tester.files[0].id, file.id);
  assert.equal((await call(url + "/retest-files/" + file.id, undefined, pub.replyToken, owner, 2, "DELETE")).status, 409);
  assert.equal((await call(url + "/retest-files/" + file.id, undefined, pub.readToken)).status, 200);
});

test("only the author receives the original checklist path, with cloud preferred and preserved on updates", async t => {
  const call = sharingFixture(t);
  const author = "author";
  const localId = "abcd1234", cloudId = "443ef671-a72c-4040-b18e-38344e176e0b";
  const body = { files: [], snapshot: { title: "QA-232", sections: [] } };
  const publish = async fields => (await call("", { ...body, ...fields, publishKey: key() }, null, author)).data.publication;
  const workflow = async (publication, account) =>
    (await call("/" + publication.id, undefined, publication.readToken, account)).data.report.workflow;

  const missing = await publish({});
  assert.equal((await workflow(missing, author)).editorPath, undefined);
  const local = await publish({ reportId: localId });
  assert.equal((await workflow(local, author)).editorPath, "/report/" + localId);
  assert.equal((await workflow(local, "another-account")).editorPath, undefined);
  assert.equal((await workflow(local)).editorPath, undefined);
  assert.equal((await workflow(local)).publicId, undefined);

  const cloud = await publish({ sourceCloudId: cloudId });
  assert.equal((await workflow(cloud, author)).editorPath, "/cloud-report/" + cloudId);
  assert.equal((await workflow(cloud, author)).publicId, undefined);
  assert.equal((await workflow(cloud, "another-account")).editorPath, undefined);

  const update = { id: local.id, ownerToken: local.ownerToken, round: 1 };
  assert.equal((await call("/prepare", { ...body, reportId: localId, sourceCloudId: cloudId, update, publishKey: key() }, null, author)).status, 200);
  assert.equal((await workflow(local, author)).editorPath, "/cloud-report/" + cloudId);
  assert.equal((await call("/prepare", { ...body, reportId: localId, update, publishKey: key() }, null, author)).status, 200);
  assert.equal((await workflow(local, author)).editorPath, "/cloud-report/" + cloudId);
});

test("a round closed without a developer reply is transferred once with its real number", () => {
  const time = "2026-12-06T12:15:00Z", id = "c".repeat(32);
  const section = { id: "s", columns: [], rows: [{ id: "r", number: "1.1", status: "НЕ ОК", cells: {} }] };
  const draft = { sections: [structuredClone(section)] };
  const workflow = { round: 1, closedAt: time, required: [["s", "r"]], results: [] };
  const report = { id, sections: [section], answers: [], workflow };
  const plan = () => Retest.planMerge(draft, report, () => "");
  Retest.applyMerge(plan(), report, String, String);
  assert.equal(plan().changes.length, 0);
  const first = Retest.roundEntries([], [], workflow).get(Retest.key("s", "r"));
  assert.deepEqual(first.map(entry => [entry.role, entry.updatedAt]), [["stage", time]]);
  workflow.history = [{ sectionId: "s", rowId: "r", rounds: [{ round: 1, entries: first }] }];
  workflow.round = 2;
  workflow.results = [{ sectionId: "s", rowId: "r", status: "OK", comment: "Повторная проверка" }];
  Retest.applyMerge(plan(), report, String, String);
  const row = draft.sections[0].rows[0], content = row.cells[Retest.historyColumn];
  assert.equal(row.status, "OK");
  assert.deepEqual(content.match(/Доработка \d+/g), ["Доработка 1", "Доработка 2"]);
  assert.equal((content.match(/Передано на проверку/g) || []).length, 2);
  assert.equal(plan().changes.length, 0);
});

test("merge preserves edited points and distinguishes successive rounds of the same link", () => {
  const draft = { sections: [{ id: "s", columns: [{ id: "check", title: "Проверка" }, { id: "comment", title: "Комментарий" }],
    rows: [{ id: "r", status: "НЕ ОК", cells: { comment: "First" } }, { id: "changed", status: "OK", cells: { check: "Edited" } }] },
    { id: "other", columns: [], rows: [] }] };
  const result = { sectionId: "s", rowId: "r", status: "OK", comment: "Retested", updatedAt: "date" };
  const report = { id: "a".repeat(32), sections: [{ id: "s", columns: [], rows: [{ id: "r", status: "НЕ ОК" }, { id: "changed", number: "2", status: "НЕ ОК" }] }],
    answers: [{ sectionId: "s", rowId: "r", status: "partially_fixed", comment: "Dev response", updatedAt: "date" }],
    workflow: { round: 1, finishedAt: "date", results: [result, { ...result, rowId: "changed", status: "ПОЧТИ ОК" }, { ...result, rowId: "absent" }] } };
  const plan = () => Retest.planMerge(draft, report, () => "");
  assert.deepEqual(plan().skipped, ["absent — пункт удалён или перемещён"]);
  assert.deepEqual(plan().changed, ["2"]);
  Retest.applyMerge(plan(), report, String, String);
  assert.equal(draft.sections[0].rows[0].status, "OK");
  assert.equal(draft.sections[0].rows[1].status, "ПОЧТИ ОК");
  assert.equal(draft.sections[0].rows[1].cells.check, "Edited");
  assert.match(draft.sections[0].rows[1].cells[Retest.historyColumn], /Retested/);
  const row = draft.sections[0].rows[0];
  assert.equal(row.cells.comment, "First");
  const history = () => row.cells[Retest.historyColumn];
  assert.match(history(), /Доработка 1.*Ответ участника.*Частично исправлено.*Dev response.*Тестировщик.*Retested/);
  assert.equal(plan().applied, 2);
  const plain = Retest.withoutServiceColumns(draft);
  assert.deepEqual(plain.sections[0].columns.map(column => column.id), ["check", "comment"]);
  assert.deepEqual(Object.keys(plain.sections[0].rows[0].cells), ["comment"]);
  assert.equal(draft.sections[0].columns.filter(Retest.serviceColumn).length, 1);
  assert.equal(plan().changes.length, 0);
  assert.equal(draft.sections[1].columns.length, 0);
  const first = Retest.roundEntries(report.answers, [result]).get(Retest.key("s", "r"));
  report.workflow.round++;
  report.workflow.history = [{ sectionId: "s", rowId: "r", rounds: [{ round: 1, entries: first }] }];
  report.workflow.results = [{ ...result, status: "ПОЧТИ ОК", comment: "Second retest" }];
  assert.equal(plan().changes.length, 1);
  Retest.applyMerge(plan(), report, String, String);
  assert.equal(row.status, "ПОЧТИ ОК");
  assert.match(history(), /Доработка 1.*Retested.*Доработка 2.*Second retest/);
  assert.equal(plan().changes.length, 0);
});
