/**
 * Made-up cases and emails for testing. The archiver itself does not know about this file.
 * For real use, delete this file and put -category:promotions -category:social back in Settings > Gmail search.
 */
const TEST_NOTE = '架空のデータです。Made-up test data.';

/** What to leave out during a test in a personal inbox: newsletters and automatic mail. A person's mail that Gmail sorts there is left out too. */
const TEST_SEARCH = '-category:promotions -category:social -category:updates -category:forums -from:(noreply OR no-reply OR notifications OR login)';

function addTestMenu_(ui) {
  ui.createMenu('🧪 Test data')
    .addItem('Prepare a fresh test', 'prepareTest')
    .addSeparator()
    .addItem('Send 5 more made-up emails', 'sendTestEmails')
    .addToUi();
}

/** One click: clean up, set up, add the made-up cases and send 5 new emails. They are not filed yet. */
function prepareTest() {
  if (!mayTest_() || !mayDelete_()) return;
  withLock_(() => { // waits up to 15 s, then throws
    resetTest_();
    setUp();
    sheet_(SETTINGS).getRange(3, 2).setValue(plain_(TEST_SEARCH));
  });
  sendTestEmails();
}

const TEST_CASES = [
  ['H-2026-001', '架空商事 Kakū Trading', 'tanaka@kaku-trading.example'],
  ['H-2026-002', 'サンプル工業 Sample Industries', 'keiri@sample-industries.example'],
  ['H-2026-003', 'Example Ltd.', 'accounts@example-ltd.example'],
];

/**
 * Five emails with new details each time: cases, documents, amounts and dates.
 * The kinds stay the same, so the result is always 3 done and 2 to check.
 * These emails go from you to you, so the client's address is in a forwarded "From:" line.
 */
function makeTestEmails_() {
  const [first, second, third] = shuffle_(TEST_CASES).map(([number, client, email]) => ({ number, client, email }));
  const court = pick_(['準備書面', '答弁書', '証拠説明書', '陳述書']);
  const [courtYear, courtMonth, courtDay] = futureDate_();
  const [payYear, payMonth, payDay] = futureDate_();
  const yen = (randomInt_(5, 90) * 11000).toLocaleString('en-US');
  const usd = (randomInt_(4, 60) * 50).toLocaleString('en-US');
  const contract = pick_(['Contract draft', 'NDA draft', 'Lease agreement', 'License agreement']);
  const notes = pick_(['We agreed to meet again next month.', 'The client will send more documents.', 'We discussed the settlement offer.', 'The client asked for a summary in English.']);
  return [
    { subject: court + 'の提出について ' + first.number, body: court + 'を添付いたします。\n提出期限：令和' + (courtYear - 2018) + '年' + courtMonth + '月' + courtDay + '日', file: court + '.pdf', text: court + '<br>架空事件 ' + first.number },
    { subject: 'Fwd: 請求書送付のご案内', body: 'From: ' + second.email + '\n\n請求書をお送りいたします。\n支払期限：' + payYear + '年' + payMonth + '月' + payDay + '日', file: '請求書.pdf', text: '請求書 INVOICE<br>' + second.client + '<br>合計 ¥' + yen },
    { subject: 'Fwd: Our invoice', body: 'From: ' + third.email + '\n\nPlease find our invoice attached.\nWe will tell you the due date later.', file: 'invoice.pdf', text: 'INVOICE<br>' + third.client + '<br>USD ' + usd },
    { subject: 'Fwd: ' + contract, body: 'From: ' + pick_(['someone', 'info', 'contact', 'sales']) + '@unknown.example\n\nPlease review the attached document.', file: contract.replace(/ /g, '_') + '.pdf', text: contract.toUpperCase() },
    { subject: 'Meeting notes ' + pick_([first, second, third]).number, body: notes },
  ];
}

const randomInt_ = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const pick_ = list => list[randomInt_(0, list.length - 1)];
const shuffle_ = list => list.map(item => [Math.random(), item]).sort((a, b) => a[0] - b[0]).map(pair => pair[1]);
/** A day 2 to 8 weeks from now, as [year, month, day] in Tokyo. */
const futureDate_ = () => format_(new Date(Date.now() + randomInt_(14, 56) * DAY), 'yyyy-MM-dd').split('-').map(Number);

/** Only the owner's mailbox is ever used. Before the first setup there is no owner yet. */
function mayTest_() {
  if (!property_('owner') || isOwner_()) return true;
  toast_('Only the owner can use the test data.');
  return false;
}

function sendTestEmails() {
  if (!mayTest_()) return;
  setUp();
  const cases = sheet_(CASES);
  if (cases.getLastRow() < 2) cases.getRange(2, 1, TEST_CASES.length, 3).setValues(TEST_CASES);
  // The made-up mail names H-2026-001 to 003, the numbers real cases get first.
  if (readCases_().some(looksReal_)) {
    toast_('The Cases sheet has real cases. Use Test data > Prepare a fresh test.');
    return;
  }
  makeCaseFolders_();
  const known = new Set(findTestEmails_().map(m => m.getId()));
  const emails = makeTestEmails_();
  toast_('Sending ' + emails.length + ' made-up emails to myself…');
  emails.forEach(({ subject, body, file, text }) => {
    GmailApp.sendEmail(me_(), subject, body + '\n\n' + TEST_NOTE, file ? { attachments: [samplePdf_(file, text)] } : {});
  });
  // Gmail search needs a few seconds to see new mail, so wait up to 30 seconds.
  const allHere = () => findTestEmails_().filter(m => !known.has(m.getId())).length >= emails.length;
  for (let i = 0; i < 15 && !allHere(); i++) Utilities.sleep(2000);
  toast_(allHere() ? 'All 5 emails have arrived. Ready.' : 'Sent. Wait a little longer before filing.');
}

/** Only mail from you to you that ends with the test note. */
function findTestEmails_() {
  return GmailApp.search('from:me to:me newer_than:7d', 0, 100).flatMap(thread => thread.getMessages())
    .filter(m => address_(m.getFrom()) === me_() && address_(m.getTo()) === me_() && !m.isInTrash())
    .filter(m => m.getPlainBody().trim().endsWith(TEST_NOTE));
}

function samplePdf_(name, text) {
  const html = '<meta charset="utf-8"><h1>' + text + '</h1><p>SAMPLE / 見本（架空のデータ）</p>';
  return Utilities.newBlob(html, 'text/html', name).getAs('application/pdf').setName(name);
}

// Test addresses end in .example, a name kept for examples. A case without an address may be a real one being typed.
const madeUp_ = address => address.endsWith('.example');
const looksReal_ = c => !c.emails.length || !c.emails.every(madeUp_);

/**
 * Asks first if anything does not look made up: a case, an email in the log, a sheet that would be deleted with rows in it,
 * or a folder in the archive that the test does not make. Cases and Log may have been emptied after real use.
 */
function mayDelete_() {
  const sheets = SpreadsheetApp.getActiveSpreadsheet().getSheets();
  const filled = d => sheets.some(s => (s.getName() === d.name ? !hasHeaders_(d) : s.getName().startsWith(d.name + ' old ')) && s.getLastRow() > 1);
  const ours = [REVIEW_FOLDER, ...TEST_CASES.map(([number, client]) => number + ' ' + clean_(client))];
  const strange = folder => { const found = folder.getFolders(); while (found.hasNext()) { const f = found.next(); if (!f.isTrashed() && !ours.includes(f.getName())) return true; } return false; };
  // Saved mail with an empty log: the log was cleared, so nothing says the mail was made up.
  const holdsMail = folder => { const found = folder.getFolders(); while (found.hasNext()) { const f = found.next(); if (!f.isTrashed() && f.getFolders().hasNext()) return true; } return false; };
  const real = [CASES, LOG].some(filled)
    || (hasHeaders_(CASES) && readCases_().some(looksReal_))
    || (hasHeaders_(LOG) && [...readLog_().byKey.values()].some(e => !list_(e.people).every(madeUp_)))
    || (isUsable_(property_('folderId')) && (strange(root_()) || (hasHeaders_(LOG) && readLog_().byKey.size === 0 && holdsMail(root_()))));
  if (!real) return true;
  const ui = SpreadsheetApp.getUi();
  return ui.alert('Delete the archive folder, the calendar and the log?', 'Some cases, emails, sheets or folders look real. Mail stays in Gmail.', ui.ButtonSet.OK_CANCEL) === ui.Button.OK;
}

/**
 * Moves the archive folder and the test emails to the trash, deletes the calendar and empties the sheets.
 * Other mail in Gmail is never touched.
 */
function resetTest_() {
  stopAutoRun();
  findTestEmails_().forEach(m => m.moveToTrash());
  if (isUsable_(property_('folderId'))) root_().setTrashed(true);
  const calendar = property_('calendarId') && CalendarApp.getCalendarById(property_('calendarId'));
  if (calendar) calendar.deleteCalendar();
  ['folderId', 'calendarId', 'sheetId'].forEach(key => PropertiesService.getScriptProperties().deleteProperty(key));
  ['start', 'readUntil', 'cases', 'slowTry', 'lookedBack'].forEach(key => PropertiesService.getUserProperties().deleteProperty(key));
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const ours = [CASES, LOG, SETTINGS];
  book.getSheets().filter(sheet => ours.some(d => sheet.getName() === 'old ' + d.name)).forEach(sheet => book.deleteSheet(sheet)); // left by a reset that stopped halfway
  ours.filter(sheet_).forEach(definition => sheet_(definition).setName('old ' + definition.name));
  ours.forEach(makeSheet_);
  book.getSheets().filter(sheet => ours.some(d => sheet.getName() === 'old ' + d.name || sheet.getName().startsWith(d.name + ' old '))).forEach(sheet => book.deleteSheet(sheet));
}
