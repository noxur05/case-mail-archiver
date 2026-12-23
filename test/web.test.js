const { test } = require('node:test');
const assert = require('node:assert/strict');
const world = require('./world');
const plain = x => JSON.parse(JSON.stringify(x));
const start = () => { const w = world(); w.mail('New matter', 'Hello', { from: 'k@law.example', files: ['a.pdf'] }); w.mail('Invoice', 'The due date is later', { from: 'a@a.example' }); w.mail('News', '', { from: 'noreply@n.example' }); w.run(); w.data = () => plain(w.g.webData()); w.find = s => w.data().emails.find(e => e.subject === s); return w; };

test('page data: only text, newest first', () => {
  const w = start(); const d = w.data(); assert.deepEqual(d.emails.map(e => e.kind), ['skipped', 'deadline', 'case']); assert.equal(d.nextNumber, 'H-2026-004'); assert.equal(d.automatic, false);
  assert.deepEqual(d.cases.map(c => c.count), [1, 0, 0]);
  w.log()[1].row[0] = new Date('2026-12-23T00:00:00Z'); assert.equal(w.find('Invoice').date, '2026-12-23 09:00');
  assert.match(plain(world({ setUp: false }).g.webData()).problem, /Set up first/);
});

test('choosing a case moves the email, and can remember the address', () => {
  const w = start(); const key = w.find('New matter').key; const r = plain(w.g.webSetCase(key, 'H-2026-002', true));
  assert.equal(r.count, 1); assert.deepEqual([w.find('New matter').kind, w.find('New matter').caseNumber], ['done', 'H-2026-002']); assert.equal(w.tab('Cases')[2][2], 'b@b.example, k@law.example'); assert.equal(w.caseFolder('H-2026-002').subs.length, 1);
  assert.throws(() => w.g.webSetCase(w.find('News').key, 'H-9999-001'), /not in the list/); assert.throws(() => w.g.webSetCase('nope', 'H-2026-001'), /not in the log/);
});

test('a new case gets its folder, and the waiting email moves there', () => {
  const w = start(); const f = w.data(); w.g.webAddCase(f.nextNumber, 'New =Client', 'k@law.example');
  assert.deepEqual([w.find('New matter').kind, w.find('New matter').caseNumber, w.data().cases.length, w.data().nextNumber], ['done', 'H-2026-004', 4, 'H-2026-005']);
  assert.throws(() => w.g.webAddCase('H-2026-004', 'x', ''), /already used/); assert.throws(() => w.g.webAddCase('12', 'x', ''), /must look like/); assert.throws(() => w.g.webAddCase('H-2026-005', ' ', ''), /client name/); assert.throws(() => w.g.webAddCase('H-2026-005', 'x', 'abc'), /email address/);
});

test('entering a deadline, or saying there is none', () => {
  let w = start(); assert.throws(() => w.g.webSetDeadline(w.find('Invoice').key, '2027-02-30'), /Check the date/);
  w.g.webSetDeadline(w.find('Invoice').key, '2027-02-03'); assert.deepEqual([w.find('Invoice').kind, w.data().deadlines[0].deadline, w.events.length], ['done', '2027-02-03', 1]);
  w = start(); w.g.webSetDeadline(w.find('Invoice').key, ''); assert.deepEqual([w.find('Invoice').kind, w.events.length], ['done', 0]);
});

test('preview shows only my own mail, and the timer can be switched', () => {
  const w = start(); const key = w.find('New matter').key; assert.deepEqual(plain(w.g.webPreview(key)), { text: 'Hello', files: ['a.pdf'] });
  w.g.webAutomatic(true); assert.equal(w.data().automatic, true); w.g.webAutomatic(false); assert.equal(w.data().automatic, false);
  w.user = 'you@x.example'; w.props.ALLOWED_EMAILS = 'you@x.example'; assert.equal(plain(w.g.webPreview(key)).note, 'other mailbox');
});

test('correcting a filed email moves its files and its date', () => {
  const w = world(); w.mail('x', '期限：2027年2月1日', { from: 'a@a.example' }); w.run(); const d = () => plain(w.g.webData()).emails[0];
  w.g.webSetCase(d().key, 'H-2026-002'); assert.deepEqual([d().caseNumber, d().kind, w.caseFolder('H-2026-002').subs.length, w.caseFolder('H-2026-001').subs.length], ['H-2026-002', 'done', 1, 0]); assert.match(w.events[0].title, /^H-2026-002/); assert.equal(w.events.length, 1);
  w.g.webSetDeadline(d().key, '2027-02-10'); assert.deepEqual([w.events.length, d().deadline, w.events[0].date.getDate()], [1, '2027-02-10', 10]); w.g.webSetDeadline(d().key, ''); assert.deepEqual([w.events.length, d().deadline], [0, '']);
  assert.throws(() => w.g.webSetDeadline(d().key, '2026-01-20'), /in the past/); assert.equal(w.run(), 0);
});

test('spam is dismissed, and can still be assigned later', () => {
  const w = start(); const key = w.find('New matter').key; const folder = w.caseFolder('00_').subs[0]; w.g.webNotNeeded(key); assert.deepEqual([w.find('New matter').kind, folder.trashed, w.run()], ['skipped', true, 0]);
  w.g.webSetCase(key, 'H-2026-001'); assert.equal(w.find('New matter').kind, 'done'); assert.equal(w.caseFolder('H-2026-001').subs.length, 2); w.g.webSetCase(w.find('News').key, 'H-2026-001'); assert.equal(w.find('News').kind, 'done');
});

test('a new case always takes the email it was made for', () => {
  const w = world(); w.mail('About H-2026-777', '', { from: 'k@law.example' }); w.run(); const e = plain(w.g.webData()).emails[0]; w.g.webAddCase('H-2026-004', 'New', '', e.key);
  assert.deepEqual([plain(w.g.webData()).emails[0].caseNumber, w.caseFolder('H-2026-004').subs.length], ['H-2026-004', 1]);
});

test('editing a case, and a whole company as one address', () => {
  const w = start(); w.g.webEditCase('H-2026-003', 'Law KK', '@law.example'); assert.equal(w.find('New matter').caseNumber, 'H-2026-003'); w.mail('b', '', { from: 'other@law.example' }); w.mail('c', '', { from: 'x@badlaw.example' }); w.run(); assert.deepEqual([w.find('b').kind, w.find('c').kind], ['done', 'case']);
  assert.throws(() => w.g.webEditCase('H-2026-003', 'x', 'law.example'), /email address/);
});

test('open emails stay on the page, however old', () => {
  const w = world(); w.mail('Old question', '', { from: 'k@law.example' }); for (let i = 0; i < 320; i++) w.mail('n' + i, '', { from: 'a@a.example' }); while (w.run()); const e = plain(w.g.webData()).emails; assert.equal(e.length, 301); assert.equal(e.at(-1).subject, 'Old question');
});

test('retry after three failures', () => {
  const w = world(); w.failFile = 'a.pdf'; w.mail('x', '', { from: 'a@a.example', files: ['a.pdf'] }); w.run(); w.run(); w.run(); w.failFile = null; w.g.webRetry(plain(w.g.webData()).emails[0].key); assert.equal(plain(w.g.webData()).emails[0].kind, 'done');
});

test('choosing a case works when the email is already deleted in Gmail', () => {
  for (const gone of [m => { m.trash = true; }, (m, w) => { w.mails.splice(w.mails.indexOf(m), 1); }]) {
    const w = world(); const m = w.mail('x', '', { from: 'k@law.example' }); w.run(); gone(m, w); w.g.webSetCase(plain(w.g.webData()).emails[0].key, 'H-2026-002'); assert.equal(plain(w.g.webData()).emails[0].kind, 'done'); assert.equal(w.caseFolder('H-2026-002').subs.length, 1); assert.equal(w.fileCount(), 1);
  }
});

test('dismissed mail stays dismissed, and one email never makes two cases', () => {
  const w = start(); const key = w.find('New matter').key; w.g.webNotNeeded(key); w.g.webAddCase('H-2026-004', 'Law', 'k@law.example'); assert.equal(w.find('New matter').kind, 'skipped');
  assert.throws(() => w.g.webAddCase('H-2026-005', 'Law', '', key), /already handled/); assert.equal(w.data().cases.length, 4);
});

test('every message for people has a Japanese version', () => {
  const fs = require('fs'), path = require('path'); const read = f => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'); const page = read('Page.html');
  const reasons = eval(page.slice(page.indexOf('const REASONS = ') + 16, page.indexOf('\n];', page.indexOf('const REASONS = ')) + 2)); const code = read('Code.gs') + read('Web.gs');
  const texts = [...code.matchAll(/(?:problem: |throw new Error\()'([^']+)'(\)|,| \}|;)/g)].map(m => m[1]); assert.ok(texts.length > 15);
  // Messages put together in the code, which the search above cannot find.
  texts.push('stopped 3 times', 'alert not sent: Invalid email: x', 'The case number must look like K-001.', 'The case number does not fit the pattern in Settings.', 'H-2026-999 is not in the list');
  for (const t of texts) assert.ok(reasons.some(([r, en, ja]) => r.test(t) && /[ぁ-ん一-龠]/.test(ja)), t);
});

test('only the owner and the listed addresses can use the page', () => {
  const w = start(); const key = w.find('New matter').key; const before = JSON.stringify([w.tab('Cases'), w.tab('Log')]);
  assert.equal(w.g.doGet().content, 'file:Page');
  const names = Object.keys(w.g).filter(n => /^web[A-Z].*[^_]$/.test(n) && typeof w.g[n] === 'function' && n !== 'webData'); assert.equal(names.length, 11);
  for (const [user, list] of [['stranger@x.example', undefined], ['stranger@x.example', 'friend@x.example'], ['', ''], ['', 'friend@x.example,']]) {
    w.user = user; if (list === undefined) delete w.props.ALLOWED_EMAILS; else w.props.ALLOWED_EMAILS = list;
    assert.match(w.g.doGet().content, /do not have access/); assert.deepEqual(plain(w.g.webData()), { problem: 'You do not have access to this page.' });
    for (const n of names) assert.throws(() => w.g[n](key, 'H-2026-001', ''), /do not have access/, n);
  }
  assert.equal(JSON.stringify([w.tab('Cases'), w.tab('Log')]), before);
  w.props.ALLOWED_EMAILS = 'other@x.example, Friend@X.example'; w.user = 'friend@x.example'; assert.equal(w.g.doGet().content, 'file:Page'); assert.equal(w.data().emails.length, 3);
});

test('a stranger cannot become the owner or learn who it is', () => {
  const w = start(); w.user = 'stranger@x.example'; const down = w.g.DriveApp.getFolderById; w.g.DriveApp.getFolderById = () => { throw new Error('not found'); };
  for (const f of ['setUp', 'startAutoRun']) assert.throws(() => w.g[f](), e => /Ask the owner/.test(e.message) && !e.message.includes('me@x.example'), f);
  const tries = w.lockTries; assert.equal(w.g.fileNewEmails(), 0); assert.equal(w.lockTries, tries); // never holds the lock the owner's timer needs
  w.g.DriveApp.getFolderById = down; w.user = 'me@x.example'; w.g.prepareTest(); assert.equal(w.props.owner, 'me@x.example'); assert.equal(plain(w.g.webData()).problem, undefined);
  w.user = 'me@x.example'; w.g.resetTest_(); assert.equal(w.props.owner, 'me@x.example'); w.user = 'stranger@x.example'; assert.throws(() => w.g.setUp()); assert.equal(w.props.owner, 'me@x.example');
  const n = world({ setUp: false }); n.g.SpreadsheetApp.getActiveSpreadsheet = () => { throw new Error('no access'); }; assert.throws(() => n.g.setUp(), /no access/); assert.equal(n.props.owner, undefined);
});

test('a listed person can decide, but their own mail is never read', () => {
  const w = start(); w.mail('Private', '', { from: 'a@a.example', box: 'friend@x.example' }); w.props.ALLOWED_EMAILS = 'friend@x.example'; const key = w.find('New matter').key; assert.equal(w.data().owner, true);
  w.user = 'friend@x.example'; const searches = w.queries.length; assert.equal(w.data().owner, false); assert.equal(w.g.webFile().count, null); assert.throws(() => w.g.webAutomatic(true), /Only the owner/);
  assert.equal(w.g.webSetCase(key, 'H-2026-002', false).count, null); w.g.webAddCase('H-2026-004', 'New', 'n@n.example'); assert.equal(w.queries.length, searches); assert.equal(w.find('Private'), undefined);
  w.user = 'me@x.example'; w.run(); assert.deepEqual([w.find('New matter').kind, w.find('New matter').caseNumber, w.find('Private')], ['done', 'H-2026-002', undefined]);
});

test('the test menu and the preview never touch the mail of another person', () => {
  const w = start(); w.props.ALLOWED_EMAILS = 'friend@x.example'; w.mail('[DEMO] x', '', { box: 'friend@x.example' }); const m = w.mails.at(-1);
  const state = () => JSON.stringify([w.tab('Cases'), w.tab('Log'), w.props, w.mails.length, w.queries.length, w.calDeleted, m.trash, m.opened]); const before = state(); w.user = 'friend@x.example';
  w.g.prepareTest(); w.g.sendTestEmails(); assert.equal(state(), before); assert.match(w.toasts.at(-1), /Only the owner/);
  w.log()[0].row[8] = 'friend@x.example'; assert.equal(plain(w.g.webPreview(w.data().emails.at(-1).key)).note, 'other mailbox'); assert.equal(m.opened, 0);
  w.user = 'me@x.example'; w.g.prepareTest(); assert.equal(w.g.fileNewEmails(), 5); w.g.prepareTest(); assert.equal(w.g.fileNewEmails(), 5);
});

test('a case page gets all of its mail, and the page every date to come', () => {
  const w = world(); w.mail('Old one', '期限：2027年3月1日', { from: 'b@b.example' }); for (let i = 0; i < 310; i++) w.mail('n' + i, i < 9 ? '期限：2027年2月' + (i + 1) + '日' : '', { from: 'a@a.example' }); while (w.run());
  const d = plain(w.g.webData()); assert.equal(d.emails.some(e => e.subject === 'Old one'), false); assert.equal(d.deadlines.length, 10); assert.equal(d.cases[1].count, 1);
  assert.deepEqual(plain(w.g.webCase('h-2026-002')), { number: 'H-2026-002', emails: [d.deadlines.at(-1)] }); assert.equal(plain(w.g.webCase('H-2026-001')).emails.length, 310);
});

test('a listed person dismisses spam and moves filed mail: the owner\'s run does the Drive part', () => {
  const w = start(); w.props.ALLOWED_EMAILS = 'friend@x.example'; const copy = w.caseFolder('00_').subs[0]; w.user = 'friend@x.example';
  w.g.webNotNeeded(w.find('New matter').key); assert.deepEqual([w.find('New matter').kind, copy.trashed], ['skipped', false]);
  w.g.webAddCase('H-2026-004', 'New', 'n@n.example'); w.g.webSetCase(w.find('Invoice').key, 'H-2026-004'); assert.deepEqual([w.find('Invoice').caseNumber, w.caseFolder('H-2026-004')], ['H-2026-004', undefined]);
  w.caseFolder('H-2026-002').setTrashed(true); assert.throws(() => w.g.webSetCase(w.find('Invoice').key, 'H-2026-002'), /cannot be opened/);
  w.user = 'me@x.example'; w.run(); assert.deepEqual([copy.trashed, w.find('New matter').link, w.caseFolder('H-2026-004').subs.length, w.caseFolder('H-2026-001').subs.length], [true, '', 1, 0]);
});

test('saving a client says so, and the owner checks mail only when waiting mail could move', () => {
  const w = start(); w.props.ALLOWED_EMAILS = 'friend@x.example'; const searches = w.queries.length;
  assert.equal(plain(w.g.webEditCase('H-2026-001', 'Kaku KK', 'a@a.example')).count, undefined); assert.equal(w.queries.length, searches);
  w.user = 'friend@x.example'; assert.equal(plain(w.g.webEditCase('H-2026-002', 'Sample KK', 'b@b.example')).count, undefined); assert.equal(plain(w.g.webAddCase('H-2026-004', 'Other', 'o@o.example')).count, undefined);
  assert.equal(plain(w.g.webAddCase('H-2026-005', 'Law', 'k@law.example')).count, null); // the waiting email fits now, and moves at the owner's check
});

test('the next case number follows the pattern in Settings', () => {
  const w = start(); const next = () => w.data().nextNumber; assert.equal(next(), 'H-2026-004'); w.now = Date.parse('2027-01-05T00:00:00Z'); assert.equal(next(), 'H-2027-001');
  w.tab('Settings')[4][1] = 'K\\d{3}'; assert.equal(next(), ''); assert.throws(() => w.g.webAddCase('H-2026-004', 'x', ''), /fit the pattern/);
  w.tab('Cases').push(['K099', 'K', 'k@k.example']); assert.equal(next(), 'K100'); assert.throws(() => w.g.webAddCase('X1', 'x', ''), /must look like K099\./);
  w.tab('Cases').push(['K999', 'K', '']); assert.equal(next(), '');
});

test('very long client names and addresses are refused', () => {
  const w = start(); assert.throws(() => w.g.webAddCase('H-2026-004', 'x'.repeat(201), ''), /client name is too long/); assert.throws(() => w.g.webEditCase('H-2026-001', 'x', 'a'.repeat(200) + '@a.example'), /address is too long/);
});

test('a stale page cannot undo what a colleague decided', () => {
  const w = start(); const e = w.find('New matter'); const seen = e.kind + ' ' + e.caseNumber; w.g.webSetCase(e.key, 'H-2026-002', false, seen);
  assert.throws(() => w.g.webNotNeeded(e.key, seen), /changed in the meantime/); assert.throws(() => w.g.webSetCase(e.key, 'H-2026-003', false, seen), /changed in the meantime/); assert.equal(w.find('New matter').caseNumber, 'H-2026-002');
});

test('"not a case" also removes the date from the calendar', () => {
  const w = world(); w.mail('x', '期限：2027年2月1日', { from: 'k@law.example' }); w.run(); assert.equal(w.events.length, 1);
  w.g.webNotNeeded(plain(w.g.webData()).emails[0].key); assert.deepEqual([w.events.length, plain(w.g.webData()).deadlines], [0, []]);
});

test('while another run holds the lock, a decision waits and says so', () => {
  const w = start(); w.locked = true; assert.throws(() => w.g.webSetCase(w.find('New matter').key, 'H-2026-001'), /Another run is still working/); assert.equal(w.find('New matter').kind, 'case'); assert.equal(w.g.webFile().count, null);
});

test('"always use this case" learns only a single address', () => {
  const w = world(); w.mail('x', '', { to: 'p@p.example, q@q.example' }); w.run(); w.g.webSetCase(plain(w.g.webData()).emails[0].key, 'H-2026-002', true); assert.equal(w.tab('Cases')[2][2], 'b@b.example');
});

test('the menu link is PAGE_URL, else the address Google gives, and no deployment ID is in the code', () => {
  const w = world(); w.g.openPage(); assert.match(w.dialog, /macros\/s\/x\/dev/); w.props.PAGE_URL = 'https://script.google.com/macros/s/abc/exec'; w.g.openPage(); assert.match(w.dialog, /abc\/exec/);
  const fs = require('fs'), path = require('path'); for (const f of ['../package.json', '../src/Web.gs']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, f), 'utf8'), /AKfy/, f);
});

test('a listed person moving filed mail to a case without a folder is told it moves later', () => {
  const w = start(); w.props.ALLOWED_EMAILS = 'friend@x.example'; w.user = 'friend@x.example'; w.g.webAddCase('H-2026-004', 'New', 'n@n.example');
  assert.equal(plain(w.g.webSetCase(w.find('Invoice').key, 'H-2026-004')).count, null); assert.equal(plain(w.g.webSetCase(w.find('Invoice').key, 'H-2026-001')).count, 0);
});

test('a lowercase pattern accepts a new case typed in capitals', () => {
  const w = start(); w.tab('Settings')[4][1] = 'k-\\d{3}'; w.g.webAddCase('K-100', 'K', 'k@k.example'); assert.ok(w.data().cases.some(c => c.number === 'K-100'));
});

test('test mail can be sent again after a made-up case or address was added', () => {
  const w = world({ setUp: false }); w.g.prepareTest(); w.g.sendTestEmails(); const sent = w.mails.length;
  w.g.webAddCase('H-2026-004', 'Test', 'x@unknown.example'); w.g.sendTestEmails(); assert.ok(w.mails.length > sent);
});

test('a listed person moves both dates of a thread: the emails share one event again', () => {
  const w = world(); w.props.ALLOWED_EMAILS = 'friend@x.example'; w.mail('Brief', '期限：2027年2月1日', { from: 'a@a.example', thread: 't1' }); w.mail('Re: Brief', 'The deadline is February 1, 2027.', { from: 'a@a.example', thread: 't1' }); w.run();
  w.user = 'friend@x.example'; for (const e of plain(w.g.webData()).emails) w.g.webSetDeadline(e.key, '2027-02-08'); assert.equal(w.events.length, 1);
});

test('a broken case number pattern shows on the page, because no run can log it', () => {
  const w = start(); assert.equal(w.data().warning, ''); w.tab('Settings')[4][1] = 'H-\\d{4}-\\d{3}|'; assert.match(w.data().warning, /case number pattern/);
});

test('a stale page cannot create a case for an email a colleague already placed', () => {
  const w = start(); w.props.ALLOWED_EMAILS = 'friend@x.example'; w.user = 'friend@x.example'; const e = w.find('New matter'); const seen = e.kind + ' ' + e.caseNumber;
  w.g.webSetCase(e.key, 'H-2026-002', false, seen);
  assert.throws(() => w.g.webAddCase('H-2026-004', 'New', '', e.key, seen), /changed in the meantime/); assert.equal(w.find('New matter').caseNumber, 'H-2026-002'); assert.equal(w.data().cases.length, 3);
});

test('a case number of digits only stays text in the log', () => {
  const w = start(); w.tab('Settings')[4][1] = '\\d{4}'; w.g.webAddCase('0042', 'Digits', 'd@d.example'); w.mail('About 0042', '', { from: 'd@d.example' }); w.run();
  assert.equal(w.find('About 0042').caseNumber, '0042');
});
