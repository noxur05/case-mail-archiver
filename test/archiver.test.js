const { test } = require('node:test');
const assert = require('node:assert/strict');
const world = require('./world');
const plain = x => JSON.parse(JSON.stringify(x));
const DONE = '✅ 完了 Done';

test('incoming, outgoing and internal mail each find the right case', () => {
  const w = world();
  w.mail('Hello', 'Hi', { from: 'A <a@a.example>', files: ['x.pdf'] });
  w.mail('Our reply', 'Thanks', { to: 'B <b@b.example>', cc: 'me@x.example' });
  w.mail('Fwd: hello', 'From: C <c@c.example>\n\nHi');
  w.mail('H-2026-002 brief', '提出期限：令和9年1月20日', { from: 'court@court.example' });
  assert.equal(w.run(), 4);
  assert.deepEqual(w.log().map(r => [r.case, r.status]), [['H-2026-001', DONE], ['H-2026-002', DONE], ['H-2026-003', DONE], ['H-2026-002', DONE]]);
  assert.equal(w.log()[3].deadline, '2027-01-20'); assert.equal(w.log()[1].people, 'b@b.example');
  assert.deepEqual(w.caseFolder('H-2026-001').subs[0].files.map(f => f.name), ['original.eml', '1_x.pdf']);
  assert.equal(w.run(), 0); assert.equal(w.fileCount(), 5); assert.equal(w.events.length, 1); assert.equal(w.log().length, 4);
});

test('mail before the start date, drafts and trash are not touched', () => {
  const w = world(); w.mail('Old', '', { from: 'a@a.example', date: new Date('2026-12-01') }); w.mail('Draft', '', { to: 'a@a.example', draft: true }); w.mail('Bin', '', { from: 'a@a.example' }).trash = true;
  assert.equal(w.run(), 0);
});

test('an older start date files old mail, over several runs', () => {
  const w = world(); for (let i = 0; i < 130; i++) w.mail('m' + i, '', { from: 'a@a.example', date: new Date(Date.parse('2026-06-01T00:00:00Z') + i * 36e5) });
  assert.equal(w.run(), 0); w.tab('Settings')[1][1] = '2026-06-01 00:00';
  assert.deepEqual([w.run(), w.run(), w.run(), w.run()], [50, 50, 30, 0]); assert.equal(w.log().length, 130); assert.equal(w.log()[0].subject, 'm0');
  w.queries.length = 0; w.run(); assert.equal(w.queries.length, 1); // back to one short search per run
});

test("only the owner's mailbox is read", () => {
  const w = world(); w.tab('Settings')[3][1] = '@x.example'; w.mail('Mine', '', { from: 'a@a.example' }); w.mail('Not mine', '', { from: 'a@a.example', box: 'you@x.example' });
  w.user = 'you@x.example'; const searches = w.queries.length; assert.equal(w.run(), 0); w.g.fileNow(); assert.match(w.toasts.at(-1), /never read/); assert.equal(w.queries.length, searches); assert.equal(w.log().length, 0);
  w.user = 'me@x.example'; assert.equal(w.run(), 1); assert.deepEqual(w.log().map(r => r.subject), ['Mine']); assert.equal(w.mails.find(m => m.box === 'you@x.example').opened, 0);
});

test('a colleague without access gets a clear message, and nothing new is created', () => {
  const w = world(); const folders = Object.keys(w.folders).length; w.user = 'you@x.example'; w.noCalendar = ['you@x.example'];
  assert.throws(() => w.g.setUp(), /Ask the owner to share/); assert.equal(w.run(), 0); assert.throws(() => w.g.startAutoRun(), /Ask the owner/); assert.equal(Object.keys(w.folders).length, folders);
});

test('newsletters, automatic and internal mail are logged but not saved', () => {
  const w = world(); w.mail('News', '', { from: 'n@shop.example', headers: { 'List-Unsubscribe': '<x>' } }); w.mail('Code', '', { from: 'no-reply@bank.example' }); w.mail('Lunch?', 'at 12'); w.mail('Out', '', { from: 'x@y.example', headers: { 'Auto-Submitted': 'auto-replied' } });
  w.mail('Court notice H-2026-001', '', { from: 'noreply@court.example' }); w.mail('Person', '', { from: 'x@y.example', headers: { 'Auto-Submitted': 'no' } });
  assert.equal(w.run(), 6); assert.deepEqual(w.log().map(r => r.status.slice(0, 1)), ['➖', '➖', '➖', '➖', '✅', '⚠']); assert.equal(w.fileCount(), 2);
});

test('unknown sender: add them to Cases, and the next run moves the email', () => {
  const w = world(); const m = w.mail('New matter', '期限：2027年2月1日', { from: 'k@law.example', files: ['a.pdf'] });
  assert.equal(w.run(), 1); assert.match(w.log()[0].status, /unknown address/); assert.equal(w.log()[0].people, 'k@law.example'); assert.match(w.events[0].title, /案件未定/);
  m.opened = 0; assert.equal(w.run(), 0); assert.equal(m.opened, 0); // not read again while nothing changed
  w.tab('Cases').push(['H-2026-004', 'New', 'k@law.example']); assert.equal(w.run(), 1); assert.equal(w.run(), 0);
  assert.equal(w.caseFolder('00_').subs.length, 0); assert.equal(w.caseFolder('H-2026-004').subs.length, 1); assert.equal(w.fileCount(), 2);
  assert.deepEqual([w.log().length, w.log()[0].case, w.log()[0].status, w.events.length], [1, 'H-2026-004', DONE, 1]); assert.match(w.events[0].title, /^H-2026-004/);
});

test('a person types the case number in the log, and the next run moves the email', () => {
  const w = world(); w.mail('Hm', '', { from: 'k@law.example' }); w.mail('News', '', { from: 'noreply@n.example' }); w.run();
  w.log()[0].row[3] = 'h-2026-002'; w.log()[1].row[3] = 'H-2026-999'; assert.equal(w.run(), 1); assert.equal(w.run(), 0);
  assert.equal(w.log()[0].status, DONE); assert.equal(w.caseFolder('H-2026-002').subs.length, 1); assert.equal(w.fileCount(), 1);
});

test('a failed email is finished later, with no copy saved twice', () => {
  const w = world(); w.failFile = 'b.pdf'; w.mail('x', '期限：2027年2月1日', { from: 'a@a.example', files: ['a.pdf', 'b.pdf'] }); w.mail('y', '', { from: 'b@b.example' });
  assert.equal(w.run(), 2); assert.match(w.log()[0].status, /Drive is down/); assert.equal(w.log()[1].status, DONE); assert.equal(w.fileCount(), 3);
  w.failFile = null; assert.equal(w.run(), 1); assert.deepEqual([w.log()[0].status, w.log()[0].tries, w.fileCount(), w.events.length, w.log().length], [DONE, 2, 4, 1, 2]);
});

test('stopped halfway: the next run finishes without a second event or file', () => {
  const w = world(); w.mail('x', '期限：2027年2月1日', { from: 'a@a.example', files: ['a.pdf'] }); w.run();
  w.log()[0].row[6] = '⏳ 処理中 Working'; assert.equal(w.run(), 1); assert.deepEqual([w.events.length, w.fileCount(), w.log()[0].status], [1, 2, DONE]);
});

test('after three tries a person gets one alert, and the alert is not filed', () => {
  const w = world(); w.failFile = 'a.pdf'; w.mail('x', '', { from: 'a@a.example', files: ['a.pdf'] });
  assert.deepEqual([w.run(), w.run(), w.run(), w.run(), w.run()], [1, 1, 1, 0, 0]);
  assert.equal(w.mails.filter(m => m.getSubject().startsWith('[Case archive]')).length, 1); assert.equal(w.log().length, 1);
});

test('choosing the case', () => {
  const w = world(); const cases = [{ number: 'H-2026-001', emails: ['a@a.example'] }, { number: 'H-2026-002', emails: ['b@b.example'] }, { number: 'H-2026-003', emails: ['b@b.example'] }];
  const f = (t, a = []) => { const r = w.g.findCase_(t, a, cases, w.g.casePattern_('H-\\d{4}-\\d{3}')); return r.found ? r.found.number : r.problem; };
  assert.equal(f('Ｈ-２０２６-００１の件'), 'H-2026-001'); assert.equal(f('hi', ['a@a.example']), 'H-2026-001'); assert.equal(f('H-2026-003', ['b@b.example']), 'H-2026-003');
  assert.match(f('hi', ['b@b.example']), /several cases/); assert.match(f('H-2026-001 H-2026-002'), /more than one/); assert.match(f('H-2026-0011'), /unknown/); assert.match(f('H-2026-999', ['a@a.example']), /not in the list/); assert.match(f('H-2026-001', ['b@b.example']), /do not match/);
});

test('nobody can pretend to be a client: not in the body, not in the display name', () => {
  const w = world(); w.mail('x', 'From: a@a.example', { from: 'bad@z.example' }); w.mail('y', '', { from: '"a@a.example" <bad@z.example>' }); w.run();
  assert.deepEqual(w.log().map(r => [r.case, r.people]), [['', 'bad@z.example'], ['', 'bad@z.example']]);
});

test('reading deadlines', () => {
  const w = world(); const f = t => plain(w.g.findDeadline_(t, new Date('2026-12-23T00:00:00Z')));
  for (const t of ['提出期限：2027年1月20日', '提出期限は令和9年1月20日です', '期日 令和９年１月２０日', 'Due date: 2027/1/20', 'due by January 20, 2027', 'The deadline is Jan. 20, 2027', '期限：2027-01-20\n> 期限：2026-01-01']) assert.deepEqual(f(t), { text: '2027-01-20' }, t);
  assert.match(f('期限：2027年2月30日').problem, /real date/); assert.match(f('期限：2026年1月5日').problem, /past/); assert.match(f('期限：2027年1月5日 期限：2027年1月6日').problem, /more than one/);
  assert.match(f('The deadline is Friday').problem, /clear date/); assert.deepEqual(f('発行日：2027年1月15日'), {}); assert.deepEqual(f('Thanks for lunch'), {});
});

test('safety: formulas, lock, time limit, time zone, changed headers, not set up', () => {
  let w = world(); const seen = []; const range = w.sheets['受信記録 Log'].getRange; w.sheets['受信記録 Log'].getRange = (...a) => { const r = range(...a), set = r.setValues; r.setValues = v => { seen.push(v[0][1]); return set(v); }; return r; };
  w.mail('=IMPORTXML("x")', '', { from: 'a@a.example' }); w.run(); assert.ok(seen.every(x => x.startsWith("'=")));
  w.locked = true; assert.equal(w.run(), null);
  w = world(); w.mail('a', '', { from: 'a@a.example' }).getRawContent = () => { w.now += 5 * 60e3; return 'raw'; }; w.mail('b', '', { from: 'a@a.example' }); assert.equal(w.run(), 1); assert.equal(w.run(), 1); assert.equal(w.run(), 0);
  w = world(); w.zone = 'Asia/Ashgabat'; assert.throws(() => w.run(), /Tokyo/);
  w = world(); w.tab('Log')[0][3] = 'x'; assert.throws(() => w.run(), /first row was changed/);
  assert.throws(() => world({ setUp: false }).run(), /Set up first/);
});

test('long file names keep their type', () => { const name = world().g.clean_('あ'.repeat(200) + '.pdf'); assert.ok(name.length <= 80 && name.endsWith('.pdf')); });

test('one timer, and only for the owner', () => {
  const w = world(); w.g.startAutoRun(); w.g.startAutoRun(); w.user = 'you@x.example'; assert.throws(() => w.g.startAutoRun(), /Only the owner/); w.g.stopAutoRun(); assert.deepEqual(w.triggers.map(t => t.user), ['me@x.example']);
});

test('the files work in any load order', () => {
  for (const files of [['Web.gs', 'TestData.gs', 'Code.gs'], ['TestData.gs', 'Code.gs', 'Web.gs']]) { const w = world({ files }); w.mail('Hello', '期限：2027年2月1日', { from: 'a@a.example' }); assert.equal(w.run(), 1); assert.equal(w.g.webData().emails[0].kind, 'done'); }
});

test('without TestData.gs the archiver works and the test menu is gone', () => {
  const w = world({ files: ['Code.gs', 'Web.gs'] }); w.g.onOpen(); assert.equal(w.menus.length, 1); w.mail('Hello', '', { from: 'a@a.example' }); assert.equal(w.run(), 1);
  const t = world(); t.g.onOpen(); assert.equal(t.menus.length, 2); for (const f of t.menus.flatMap(m => m.items)) assert.equal(typeof t.g[f], 'function', f);
});

test('test data: random details, always 3 done and 2 to check', () => {
  const seen = new Set();
  for (let i = 0; i < 60; i++) {
    const w = world({ setUp: false }); w.g.setUp(); w.g.sendTestEmails(); assert.equal(w.run(), 5); seen.add(w.mails.map(m => m.getSubject() + m.getPlainBody()).join());
    assert.deepEqual(w.log().map(r => r.status), [DONE, DONE, '⚠️ 期限を確認 Check deadline: no clear date', '⚠️ 案件を確認 Check case: unknown address, no case number', DONE]);
    const [, ry, rm, rd] = w.mails[0].getPlainBody().match(/令和(\d+)年(\d+)月(\d+)日/).map(Number); assert.equal(w.log()[0].deadline, [ry + 2018, rm, rd].map(x => String(x).padStart(2, '0')).join('-'));
    assert.equal(w.fileCount(), 9); assert.equal(w.events.length, 2); assert.equal(w.run(), 0);
  }
  assert.ok(seen.size > 55);
});

const oldVersion = () => { const w = world({ setUp: false }); const put = (name, rows) => w.g.SpreadsheetApp.getActiveSpreadsheet().insertSheet(name).getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  w.props.folderId = w.g.DriveApp.createFolder('old').getId(); w.props.calendarId = 'cal'; put('受信記録 Log', [['受信 Received', 'x']]);
  put('案件一覧 Cases', [['案件番号 Case', '依頼者 Client', 'メール Email', 'フォルダ Folder'], ['H-2026-001', 'Kaku', 'a@kaku.example', 'https://drive.google.com/drive/folders/gone']]); return w; };

test('set up over an older version: works at once, and keeps the old log', () => {
  const w = oldVersion(); w.g.setUp(); assert.ok(Object.keys(w.sheets).some(k => k.startsWith('受信記録 Log old')));
  w.mail('Hello', '', { from: 'a@kaku.example' }); assert.equal(w.run(), 1); assert.equal(w.g.webData().emails[0].kind, 'done'); assert.equal(w.caseFolder('H-2026-001').subs.length, 1);
});

test('prepare a fresh test: one click, from any state, many times', () => {
  for (const w of [world({ setUp: false }), oldVersion()]) {
    const demo = w.mail('[DEMO] x'), mine = w.mail('Shopping list'), theirs = w.mail('Hi', '', { from: 'k@law.example' }); w.now += 60e3; w.answer = 'must not ask';
    for (let i = 0; i < 3; i++) { w.now += 60e3; w.g.prepareTest(); assert.equal(w.log().length, 0); assert.equal(w.run(), 5); assert.ok(w.queries.pop().endsWith('-from:(noreply OR no-reply OR notifications OR login)')); }
    assert.deepEqual([demo.trash, mine.trash, theirs.trash], [false, false, false]); assert.equal(Object.keys(w.sheets).length, 3); assert.equal(w.g.webData().emails.length, 5);
  }
});

test('prepare a fresh test asks first when a case looks real', () => {
  const w = world(); w.tab('Cases').push(['H-2026-004', 'Tanaka', 'tanaka@example.com']); w.answer = 'CANCEL'; const folder = w.props.folderId; w.g.prepareTest(); assert.equal(w.folders[folder].trashed, false); w.answer = 'OK'; w.g.prepareTest(); assert.equal(w.folders[folder].trashed, true);
});

test('more dates: hearings, までに, changes, no year, two deadlines', () => {
  const w = world(); const f = t => plain(w.g.findDeadline_(t, new Date('2026-12-23T00:00:00Z')));
  for (const t of ['Hearing on January 20, 2027 at 10:00', 'Please reply by January 20, 2027', 'Our meeting is on Wednesday, Jan 20, 2027', '令和9年1月20日までにご提出ください', '2027年1月20日(水)までに', '〆切：2027年1月20日', 'due 20 January 2027', 'The hearing will be on 20th January 2027.', '次回期日は令和9年1月20日午前10時です', 'Deadline: January 20th, 2027']) assert.deepEqual(f(t), { text: '2027-01-20' }, t);
  for (const t of ['期日：2027年1月20日は取り消されました', '提出期限：2027年1月20日（水）から2月3日に変更', 'The hearing on January 20, 2027 is cancelled']) assert.match(f(t).problem || '', /changed or cancelled/, t);
  for (const t of ['提出期限：1月20日\n支払期限：2027年2月1日', '支払期限：2027年2月1日\n提出期限は来週金曜日', 'Payment is due January 20.', '1月20日までにお願いします', 'Meeting on January 20', 'Please reply by January 20']) assert.match(f(t).problem || '', /no clear date/, t);
  for (const t of ['We met on December 1, 2026', 'Our meeting on December 1, 2026 was useful', 'Due to rain, we stayed home', 'I may cancel my gym', '2027年1月20日発行', 'Written by Tanaka']) assert.deepEqual(f(t), {}, t);
});

test('a reply does not repeat the date of the older email', () => {
  const w = world(); w.mail('Re: brief', 'Thank you.\n\n-----Original Message-----\n期限：2027年2月1日', { from: 'a@a.example' }); w.mail('RE: brief', 'OK\n\nFrom: B\nSent: Monday\n期限：2027年2月1日', { from: 'a@a.example' }); w.run(); assert.equal(w.events.length, 0); assert.ok(w.log().every(r => r.status === DONE));
});

test('a log longer than one sheet of 1000 rows', () => {
  const w = world(); for (let i = 0; i < 1010; i++) w.mail('m' + i, '', { from: 'noreply@n.example' }); while (w.run()); assert.equal(w.log().length, 1010);
  w.tab('Cases').push(['H-2026-004', 'N', 'k@law.example']); w.mail('new', '', { from: 'k@law.example' }); assert.equal(w.run(), 1); // a changed list does not reread old mail
});

test('Drive is down for an hour: everything is filed later, with one alert each', () => {
  const w = world(); w.mail('x', '', { from: 'a@a.example', files: ['a.pdf'] }); w.failFile = '.'; for (let i = 0; i < 15; i++) w.run(); w.failFile = null; for (let i = 0; i < 13; i++) w.run();
  assert.equal(w.log()[0].status, DONE); assert.equal(w.mails.filter(m => m.getSubject().startsWith('[Case archive]')).length, 1);
});

test('Gmail is down for a moment: the email is not given up', () => {
  const w = world(); w.failFile = '.'; w.mail('x', '', { from: 'a@a.example' }); w.run(); w.failFile = null; w.gmailDown = true; w.run(); w.gmailDown = false; w.run(); assert.equal(w.log()[0].status, DONE);
});

test('an email moved out of Spam days later is found', () => {
  const w = world(); w.run(); const late = new Date(w.now); w.now += 26 * 36e5; w.run(); w.mail('Was in spam', '', { from: 'a@a.example', date: late }); w.run(); assert.equal(w.log().length, 0); w.now += 24 * 36e5; w.run(); assert.equal(w.log().length, 1);
});

test('a deleted case folder is replaced, and Drive problems never make a second archive', () => {
  const w = world(); w.mail('x', '', { from: 'a@a.example' }); w.run(); w.caseFolder('H-2026-001').setTrashed(true); w.mail('y', '', { from: 'a@a.example' }); w.run();
  const good = w.folders[w.props.folderId].subs.filter(s => s.name.startsWith('H-2026-001') && !s.trashed); assert.deepEqual(good.map(s => s.subs.length), [1]);
  const root = w.props.folderId; w.driveDown = true; assert.throws(() => w.g.setUp(), /Drive is down/); assert.equal(w.props.folderId, root);
});

test('a shared office address, bold From lines, same Message-ID, half-typed case', () => {
  const w = world(); w.tab('Settings')[3][1] = '@x.example'; w.mail('Inquiry', '', { from: 'k@law.example', headers: { 'List-ID': '<info.x.example>', Precedence: 'list', 'List-Unsubscribe': 'x' } }); w.mail('Fwd: q', '*From:* C <c@c.example>'); const h = { 'Message-ID': '<same>' }; w.mail('one', '', { from: 'a@a.example', headers: h }); w.mail('two', '', { from: 'a@a.example', headers: h });
  w.tab('Cases').push(['H-2026-004', '', '']); assert.equal(w.run(), 4); assert.deepEqual(w.log().map(r => r.case), ['', 'H-2026-003', 'H-2026-001', 'H-2026-001']); assert.match(w.log()[0].status, /unknown address/); assert.equal(w.run(), 0); assert.equal(w.caseFolder('H-2026-004'), undefined);
});

test('dates in everyday office mail', () => {
  const w = world(); const f = t => plain(w.g.findDeadline_(t, new Date('2026-12-23T00:00:00Z')));
  for (const t of ['2027年1月20日（水）17時までにご提出ください', '2027年1月20日 17:00までに', '令和9年1月20日午後5時までに', '2027年1月20日(水)必着', '打合せ日時：2027年1月20日', '打ち合わせの日程は2027年1月20日です', '面談日：2027年1月20日 14:00', 'The hearing is scheduled for January 20, 2027', 'The hearing will be held on January 20, 2027', 'Send it by 5:00 p.m. on January 20, 2027', 'no later than January 20, 2027', '提出は2027年1月20日までです', '提出期限：2027年1月20日\n期限は厳守してください', '提出期限：2027年1月20日\n住所変更のお知らせもご覧ください', 'Deadline: January 20, 2027\nPlease send it in due course']) assert.deepEqual(f(t), { text: '2027-01-20' }, t);
  for (const t of ['1/20までに', '1月20日17時までに', 'Please answer before January 20', 'by 01/20/2027', 'Please reply by Friday', '来週金曜日までに', 'The meeting is on January 20']) assert.match(f(t).problem || '', /no clear date/, t);
  for (const t of ['The hearing has been moved to January 20, 2027', '次回の打合せは中止になりました', '期日変更のお知らせ\n新しい期日：2027年1月20日']) assert.match(f(t).problem || '', /changed or cancelled/, t);
  for (const t of ['2026年12月29日から2027年1月3日まで休業いたします', '2027年1月5日まで不在です', '契約期間は2026年4月1日から2027年3月31日まで', 'due diligence report', 'with all due respect', 'Thank you for the meeting on December 1', 'We moved to a new office', 'Written by Tanaka on December 1, 2026', '請求書 2026/12/20 発行', 'Call me at 03-1234-5678 by phone', 'I read 24/7']) assert.deepEqual(f(t), {}, t);
});

test('a deadline in the subject counts, but not in a reply', () => {
  const w = world(); w.mail('提出期限：2027年1月20日', '', { from: 'a@a.example' }); w.mail('Re: 提出期限：2027年1月20日', 'OK', { from: 'a@a.example' }); w.run(); assert.deepEqual(w.log().map(r => r.deadline), ['2027-01-20', '']);
});

test('what a person decided comes before a pile of new mail', () => {
  const w = world(); w.mail('Q', '', { from: 'k@law.example' }); w.run(); for (let i = 0; i < 120; i++) w.mail('n' + i, '', { from: 'a@a.example' }); w.g.webSetCase(plain(w.g.webData()).emails[0].key, 'H-2026-002'); assert.equal(w.log()[0].status, DONE);
});

const alerts = w => w.mails.filter(m => m.getSubject().startsWith('[Case archive]'));

test('から, ~ and 迄 next to a deadline: only a real period is left out', () => {
  const w = world(); const f = t => plain(w.g.findDeadline_(t, new Date('2026-12-23T00:00:00Z')));
  for (const t of ['裁判所から、答弁書の提出期限は2027年1月20日までと連絡がありました。', '書類を受領してから、2027年1月20日までにご返送ください。', '受付時間9:00~17:00、提出は2027年1月20日までです', '2027年1月20日迄にご提出ください']) assert.deepEqual(f(t), { text: '2027-01-20' }, t);
  for (const t of ['1月20日迄にお願いします', '年末年始は12月29日から1月3日まで休業します。提出期限は2027年1月20日です', '12/29~1/3まで不在、面談は2027年1月20日']) assert.match(f(t).problem || '', /no clear date/, t);
  for (const t of ['2026年12月29日(火)~2027年1月3日(日)まで休業', '12月29日 9:00から1月3日 17:00まで年末年始のお休み']) assert.deepEqual(f(t), {}, t);
  assert.deepEqual(plain(w.g.findDeadline_('提出期限：令和元年12月20日', new Date('2019-12-01T00:00:00Z'))), { text: '2019-12-20' });
});

test('a case typed for an email deleted in Gmail: the files and the date follow, and a Gmail error waits', () => {
  const w = world(); const m = w.mail('Hm', '期限：2027年2月1日', { from: 'k@law.example', files: ['a.pdf'] }); const n = w.mail('News', '', { from: 'noreply@n.example' }); w.run();
  w.mails.splice(w.mails.indexOf(m), 1); w.mails.splice(w.mails.indexOf(n), 1); w.log()[0].row[3] = 'H-2026-002'; w.log()[1].row[3] = 'H-2026-002';
  w.gmailDown = true; w.run(); assert.match(w.log()[0].status, /Check case/);
  w.gmailDown = false; w.run(); assert.deepEqual([w.log()[0].status, w.caseFolder('H-2026-002').subs.length, w.caseFolder('00_').subs.length], [DONE, 1, 0]); assert.match(w.events[0].title, /^H-2026-002/);
  assert.deepEqual([w.log()[1].case, w.log()[1].status], ['', '➖ 対象外 Not filed: the email was deleted in Gmail']);
});

test('outgoing mail: a fake address in a recipient name never picks the case', () => {
  const w = world(); w.mail('x', '', { to: '"a@a.example" <bad@z.example>' }); w.mail('y', '', { to: '"Tanaka, b@b.example" <c@c.example>, d@d.example' }); w.run();
  assert.deepEqual(w.log().map(r => [r.case, r.people]), [['', 'bad@z.example'], ['H-2026-003', 'c@c.example, d@d.example']]);
});

test('more than 50 emails waiting for the hourly try: the hour holds', () => {
  const w = world(); w.failFile = 'a.pdf'; for (let i = 0; i < 60; i++) w.mail('m' + i, '', { from: 'a@a.example', files: ['a.pdf'] });
  while (w.run()); w.now += 60 * 60e3; assert.equal(w.run(), 50); assert.equal(w.run(), 0); assert.equal(alerts(w).length, 60);
});

test('prepare a fresh test asks first when an old sheet or a folder holds real data', () => {
  const kinds = [w => w.g.SpreadsheetApp.getActiveSpreadsheet().insertSheet('受信記録 Log old 2026-01-01 00.00.00').getRange(1, 1, 2, 1).setValues([['x'], ['real']]), w => w.folders[w.props.folderId].createFolder('H-2025-010 Tanaka')];
  for (const real of kinds) {
    const w = world({ setUp: false }); w.g.prepareTest(); real(w); const root = w.props.folderId, sheets = Object.keys(w.sheets).join();
    w.answer = 'CANCEL'; w.g.prepareTest(); assert.deepEqual([w.folders[root].trashed, w.calDeleted, Object.keys(w.sheets).join()], [false, 0, sheets]);
    w.answer = 'OK'; w.g.prepareTest(); assert.equal(w.folders[root].trashed, true);
  }
});

test('made-up mail is never sent while the Cases sheet has real cases', () => {
  const w = world(); w.tab('Cases').push(['H-2026-004', 'Tanaka', 'tanaka@example.com']); const sent = w.mails.length; w.g.sendTestEmails(); assert.equal(w.mails.length, sent); assert.match(w.toasts.at(-1), /real cases/);
});

test('stopped right after the first file, then a changed case list: still one original', () => {
  const w = world(); w.mail('x', '', { from: 'a@a.example', files: ['a.pdf'] });
  let then; const blob = w.g.Utilities.newBlob; w.g.Utilities.newBlob = (...a) => { then = then || w.tab('Log').map(r => [...r]); return blob(...a); };
  w.run(); w.tab('Log').splice(0, Infinity, ...then); // as if Google stopped the script at the first file
  w.tab('Cases')[1][2] = 'a2@a.example'; w.tab('Cases')[2][2] = 'b@b.example, a@a.example'; w.run();
  assert.equal(Object.values(w.folders).flatMap(f => f.files).filter(f => f.name === 'original.eml').length, 1); assert.equal(w.log()[0].status, DONE);
});

test('an Outlook forward: From: Name [mailto:address]', () => {
  const w = world(); w.mail('Fwd: x', 'From: Tanaka [mailto:c@c.example]\nSent: Monday\n\nHi'); w.run(); assert.deepEqual([w.log()[0].case, w.log()[0].people], ['H-2026-003', 'c@c.example']);
});

test('an out-of-office reply from a client is filed, but "back by" is no deadline', () => {
  const w = world(); w.mail('Automatic reply: brief', 'I am out of the office and back by January 20, 2027.', { from: 'a@a.example' });
  w.mail('Re: brief', 'Back by January 20, 2027.', { from: 'b@b.example', headers: { 'Auto-Submitted': 'auto-replied' } }); w.mail('不在者財産管理人の件', '期限：2027年1月20日', { from: 'c@c.example' }); w.run();
  assert.deepEqual(w.log().map(r => [r.case, r.status, r.deadline]), [['H-2026-001', DONE, ''], ['H-2026-002', DONE, ''], ['H-2026-003', DONE, '2027-01-20']]); assert.equal(w.events.length, 1);
});

test('replies in other forms do not repeat the older date either', () => {
  const w = world(); for (const s of ['[H-2026-001] RE: brief', 'SV: brief', 'AW: brief', 'Ｒｅ：brief']) w.mail(s, 'OK\n\n-----Original Message-----\n期限：2027年2月1日', { from: 'a@a.example' });
  w.mail('RE: brief', 'From: B\nSent: Monday\n期限：2027年2月1日', { from: 'a@a.example' }); w.run(); assert.equal(w.events.length, 0); assert.ok(w.log().every(r => r.status === DONE));
});

test('a broken or lowercase case number pattern', () => {
  const w = world(); w.mail('x', '', { from: 'a@a.example' }); w.tab('Settings')[4][1] = 'H-(\\d{4}'; assert.throws(() => w.run(), /case number pattern/); assert.deepEqual([w.log().length, alerts(w).length], [0, 0]);
  w.tab('Settings')[4][1] = ''; assert.throws(() => w.run(), /case number pattern/);
  w.tab('Settings')[4][1] = 'k-\\d{3}'; w.tab('Cases').push(['K-123', 'K', 'k@k.example']); w.mail('About K-123', '', { from: 'z@z.example' }); w.run(); assert.deepEqual(w.log().map(r => r.case), ['H-2026-001', 'K-123']);
});

test('old mail filed late: a past deadline is logged, but no event in the past', () => {
  const w = world(); w.tab('Settings')[1][1] = '2026-06-01 00:00';
  w.mail('old', '期限：2026年7月1日', { from: 'a@a.example', date: new Date('2026-06-10T00:00:00Z') }); w.mail('late', '期限：2026年7月1日', { from: 'a@a.example', date: new Date('2026-07-05T00:00:00Z') }); w.run();
  assert.deepEqual(w.log().map(r => [r.status, r.deadline]), [[DONE, '2026-07-01'], ['⚠️ 期限を確認 Check deadline: the date is in the past', '']]); assert.equal(w.events.length, 0);
});

test('an alert that cannot be sent shows in the status, also after the next try', () => {
  const w = world(); w.sendFails = true; w.failFile = 'a.pdf'; w.mail('x', '', { from: 'a@a.example', files: ['a.pdf'] }); w.run(); w.run(); w.run();
  assert.match(w.log()[0].status, /^❌.*Drive is down\nalert not sent: Invalid email/); assert.match(plain(w.g.webData()).emails[0].note, /\nalert not sent/);
  w.now += 60 * 60e3; w.run(); assert.equal(w.log()[0].tries, 4); assert.equal(w.log()[0].status.split('alert not sent').length, 2);
  w.sendFails = false; w.failFile = null; w.g.webRetry(plain(w.g.webData()).emails[0].key); assert.equal(w.log()[0].status, DONE);
});

test('one event for a thread that repeats its deadline, and each email can leave it', () => {
  const w = world(); w.mail('Brief', '期限：2027年2月1日', { from: 'a@a.example', thread: 't1' }); w.mail('Re: Brief', 'The deadline is February 1, 2027.\n\n-----Original Message-----', { from: 'a@a.example', thread: 't1' }); w.run();
  assert.equal(w.events.length, 1); assert.equal(plain(w.g.webData()).deadlines.length, 2); const [b, a] = plain(w.g.webData()).emails.map(e => e.key);
  w.g.webSetCase(b, 'H-2026-002'); assert.deepEqual(w.events.map(e => e.title), ['H-2026-001 Brief', 'H-2026-002 Re: Brief']);
  w.g.webSetCase(b, 'H-2026-001'); assert.equal(w.events.length, 1);
  w.g.webSetDeadline(a, ''); assert.deepEqual(w.events.map(e => [e.title, e.description]), [['H-2026-001 Re: Brief', plain(w.g.webData()).emails[0].link]]); // the first email left, so the event shows the reply
  w.g.webSetDeadline(b, ''); assert.equal(w.events.length, 0);
});

test('an event of the older version, tagged mailId, is still found, moved and removed', () => {
  const w = world(); w.mail('x', '期限：2027年2月1日', { from: 'a@a.example' }); w.run(); const key = plain(w.g.webData()).emails[0].key; w.events[0].tags = { mailId: key };
  w.g.webSetCase(key, 'H-2026-002'); assert.deepEqual(w.events.map(e => e.title), ['H-2026-002 x']); w.g.webSetDeadline(key, ''); assert.equal(w.events.length, 0);
});

test('after 24 tries the script stops trying', () => {
  const w = world(); w.failFile = 'a.pdf'; w.mail('x', '', { from: 'a@a.example', files: ['a.pdf'] });
  for (let i = 0; i < 30; i++) { w.run(); w.now += 60 * 60e3; } assert.deepEqual([w.log()[0].tries, alerts(w).length], [24, 1]);
  w.failFile = null; w.run(); assert.equal(w.log()[0].tries, 24); assert.match(w.log()[0].status, /Drive is down/);
});

test('an email that stopped the script three times: one alert, then the hourly try', () => {
  const w = world(); w.mail('x', '', { from: 'a@a.example' }); w.run(); const row = w.log()[0].row; row[6] = '⏳ 処理中 Working'; row[7] = 3;
  assert.equal(w.run(), 0); assert.deepEqual([w.log()[0].status, w.log()[0].tries, alerts(w).length], ['❌ エラー Error: stopped 3 times', 3, 1]);
  w.run(); assert.equal(w.log()[0].tries, 3); w.now += 60 * 60e3; w.run(); assert.deepEqual([w.log()[0].status, w.log()[0].tries], [DONE, 4]);
});

test('a failed email that is then deleted in Gmail is marked and left alone', () => {
  const w = world(); w.failFile = 'a.pdf'; const m = w.mail('x', '', { from: 'a@a.example', files: ['a.pdf'] }); w.run(); m.trash = true; w.failFile = null;
  w.run(); w.run(); assert.deepEqual([w.log()[0].status, w.log()[0].tries], ['➖ 対象外 Not filed: the email was deleted in Gmail', 1]);
});

test('Settings: Start as a real date, and an empty alert address means the owner', () => {
  const w = world(); w.tab('Settings')[1][1] = new Date('2026-12-01T00:00:00Z'); w.tab('Settings')[5][1] = ''; w.failFile = 'a.pdf';
  w.mail('x', '', { from: 'a@a.example', files: ['a.pdf'], date: new Date('2026-12-10T00:00:00Z') }); w.mail('older', '', { from: 'a@a.example', date: new Date('2026-11-30T00:00:00Z') }); w.run(); w.run(); w.run();
  assert.deepEqual(w.log().map(r => r.subject), ['x']); assert.deepEqual(alerts(w).map(m => m.getTo()), ['me@x.example']);
});

test('outgoing mail sent only as Bcc finds its case', () => {
  const w = world(); w.mail('Copy', '', { to: 'me@x.example', bcc: 'Kaku <a@a.example>' }); w.run(); assert.equal(w.log()[0].case, 'H-2026-001');
});

test('a Drive error with one decided email never blocks new mail', () => {
  const w = world(); const m = w.mail('Hm', '', { from: 'k@law.example' }); w.mail('Spam', '', { from: 'z@z.example' }); w.run(); w.props.ALLOWED_EMAILS = 'friend@x.example';
  w.mails.splice(w.mails.indexOf(m), 1); w.log()[0].row[3] = 'H-2026-002'; w.user = 'friend@x.example'; w.g.webNotNeeded(plain(w.g.webData()).emails.find(e => e.subject === 'Spam').key); w.user = 'me@x.example';
  w.driveFails = true; w.mail('New', '', { from: 'a@a.example' }); w.run(); assert.deepEqual(w.log().map(r => r.subject), ['Hm', 'Spam', 'New']); assert.match(w.log()[0].status, /Check case/);
  w.driveFails = false; w.run(); assert.deepEqual([w.log()[0].status, w.caseFolder('H-2026-002').subs.length, w.caseFolder('00_').subs.filter(f => !f.trashed).length], [DONE, 1, 0]);
});

test('a deadline next to a closing period goes to a person, not lost', () => {
  const w = world(); const f = t => plain(w.g.findDeadline_(t, new Date('2026-12-23T00:00:00Z')));
  for (const t of ['12月29日から1月3日まで休業。2027年1月10日までに提出してください。', '年末年始休業：12/29~1/3まで。Please reply by January 10, 2027.', '12/29~1/3まで休業、書類は2027年1月10日必着']) assert.match(f(t).problem || '', /no clear date/, t);
  for (const t of ['弊社は12/29-1/3まで休業です', '毎月1日から10日まで受付']) assert.deepEqual(f(t), {}, t);
});

test('the alert note stays when a later try stops halfway', () => {
  const w = world(); w.sendFails = true; w.failFile = 'a.pdf'; const m = w.mail('x', '', { from: 'a@a.example', files: ['a.pdf'] }); w.run(); w.run(); w.run();
  const files = m.getAttachments; let then; m.getAttachments = (...a) => { then = then || w.tab('Log').map(r => [...r]); return files(...a); };
  w.now += 60 * 60e3; w.run(); w.tab('Log').splice(0, Infinity, ...then); // as if Google stopped the script before the attachments
  assert.match(w.log()[0].status, /^⏳.*\nalert not sent/); m.getAttachments = files; w.now += 60 * 60e3; w.run(); assert.match(w.log()[0].status, /^❌.*\nalert not sent/);
});

test('a date typed on the page joins the thread, so a reply with the same date makes no second event', () => {
  const w = world(); w.mail('Brief', 'Please reply soon. 期限は追ってご連絡します。', { from: 'a@a.example', thread: 't1' }); w.run(); const key = plain(w.g.webData()).emails[0].key;
  w.g.webSetDeadline(key, '2027-02-01'); w.mail('Brief 2', '期限：2027年2月1日', { from: 'a@a.example', thread: 't1' }); w.run(); assert.equal(w.events.length, 1);
});

test('a long Message-ID still gets a calendar tag, and a dot or a space after an address is not part of it', () => {
  const w = world(); w.mail('x', '期限：2027年2月1日', { from: 'a@a.example', headers: { 'Message-ID': '<' + 'a'.repeat(80) + '@mail.example>' } }); w.run(); assert.equal(w.events.length, 1);
  w.g.webSetDeadline(plain(w.g.webData()).emails[0].key, ''); assert.equal(w.events.length, 0);
  w.mail('Fwd: y', 'From: c@c.example.\n\nHi'); w.tab('Settings')[5][1] = '  boss@x.example  '; w.run(); assert.equal(w.log()[1].people, 'c@c.example'); assert.equal(w.g.readSettings_().alert, 'boss@x.example');
});

test('automatic replies are known by Precedence too, and Gmail may call a deleted email an invalid argument', () => {
  const w = world(); w.mail('Re: brief', 'Back by January 20, 2027.', { from: 'a@a.example', headers: { Precedence: 'auto_reply' } }); w.run(); assert.equal(w.log()[0].deadline, '');
  const m = w.mail('Hm', '', { from: 'k@law.example' }); w.run(); w.mails.splice(w.mails.indexOf(m), 1); w.log()[1].row[3] = 'H-2026-002';
  const get = w.g.GmailApp.getMessageById; w.g.GmailApp.getMessageById = id => { try { return get(id); } catch (error) { throw new Error('Invalid argument: ' + id); } };
  w.run(); assert.equal(w.log()[1].status, DONE);
});

test('a court notice sent by a program keeps its date; only out-of-office replies lose it', () => {
  const w = world(); w.mail('H-2026-001 期日のお知らせ', '口頭弁論期日：令和9年1月20日', { from: 'court@court.example', headers: { 'Auto-Submitted': 'auto-generated' } });
  assert.equal(w.run(), 1); assert.deepEqual([w.log()[0].case, w.log()[0].deadline, w.log()[0].status], ['H-2026-001', '2027-01-20', DONE]); assert.equal(w.events.length, 1);
});

test('an address in a comment or in brackets after the real one never picks the case', () => {
  const w = world(); w.mail('Hello', '', { from: 'evil@x2.example (a@a.example)' }); w.mail('Hi', '', { from: 'evil@x2.example [a@a.example]' }); w.mail('Fwd: x', 'From: Tanaka [mailto:c@c.example]\n\nHi');
  w.run(); assert.deepEqual(w.log().map(r => [r.people, r.case]), [['evil@x2.example', ''], ['evil@x2.example', ''], ['c@c.example', 'H-2026-003']]);
});

test('prepare a fresh test asks first when the log was emptied but saved mail is still in the archive', () => {
  const w = world({ setUp: false }); w.g.prepareTest(); w.mail('Contract', '', { from: 'someone@unknown.example' }); w.run(); const root = w.props.folderId;
  w.tab('Log').splice(1); w.tab('Cases').splice(1);
  w.answer = 'CANCEL'; w.g.prepareTest(); assert.deepEqual([w.folders[root].trashed, w.calDeleted], [false, 0]);
  w.answer = 'OK'; w.g.prepareTest(); assert.equal(w.folders[root].trashed, true);
});
