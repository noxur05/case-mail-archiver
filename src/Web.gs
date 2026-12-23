/**
 * The web page. It shows the same Cases and Log sheets and uses the same archiver code.
 * Names ending in _ are private: google.script.run can't call them. Dates are sent as text.
 */
const PAGE_EMAILS = 300;      // the newest; open ones come however old, and a case page asks webCase for the rest
const PREVIEW_LENGTH = 1500;  // characters
const PAGE_LOCK_WAIT = 15000; // ms; a person waits longer than the timer does
const LONGEST = 200;          // characters in a client name or one address: more is a paste gone wrong
const OPEN = ['case', 'deadline', 'failed'];

function doGet() {
  if (!isAllowed_()) {
    return HtmlService.createHtmlOutput('<p style="font:18px/1.7 sans-serif;margin:15vh auto;max-width:480px;text-align:center">この画面を開く権限がありません。管理者にご連絡ください。<br><br>You do not have access to this page. Please ask the owner.</p>').setTitle('案件メール Case mail');
  }
  return HtmlService.createHtmlOutputFromFile('Page').setTitle('案件メール Case mail')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Who may use the page: the owner, and the addresses in the script property ALLOWED_EMAILS (separate with commas).
 * They also need the Sheet, the folder and the calendar shared with them, because the page runs as the person who opens it.
 */
function isAllowed_() {
  const owner = property_('owner');
  return !owner || owner === me_() || (!!me_() && list_(property_('ALLOWED_EMAILS') || '').includes(me_()));
}

function checkAllowed_() {
  if (!isAllowed_()) throw new Error('You do not have access to this page.');
}

/** Everything the page shows. */
function webData() {
  try { checkAllowed_(); checkSetUp_(); } catch (error) { return { problem: error.message }; }
  // A broken setting stops every run before anything is logged, so the page must say so.
  let warning = '';
  try { readSettings_(); } catch (error) { warning = error.message; }
  const me = me_(), today = format_(new Date(), 'yyyy-MM-dd');
  const log = [...readLog_().byKey.values()];
  const counts = new Map();
  log.forEach(e => { if (e.savedIn) counts.set(e.caseNumber, (counts.get(e.caseNumber) || 0) + 1); });
  const cases = sheet_(CASES).getDataRange().getValues().slice(1).filter(row => row[0]).map(row => {
    const number = caseNumber_(row[0]);
    return { number, client: String(row[1]), emails: list_(row[2]), link: String(row[3]), count: counts.get(number) || 0 };
  });
  return {
    me, owner: property_('owner') === me, today, warning, cases, nextNumber: suggestNumber_([...cases.map(c => c.number), ...log.map(e => e.caseNumber)]),
    emails: log.filter((e, i) => i >= log.length - PAGE_EMAILS || OPEN.includes(kindOf_(e.status))).map(e => webEmail_(e, me)).reverse(),
    // Every date to come: the page lists the first few, and each case shows all of its own.
    deadlines: log.filter(e => e.deadline && text_(e.deadline, 'yyyy-MM-dd') >= today).map(e => webEmail_(e, me))
      .sort((a, b) => a.deadline.localeCompare(b.deadline)),
    automatic: timers_().length > 0,
    folder: root_().getUrl(), sheet: book_().getUrl(),
  };
}

/** All mail of one case, however old. */
function webCase(number) {
  checkAllowed_();
  checkSetUp_();
  const me = me_(), clean = caseNumber_(number);
  return { number: clean, emails: [...readLog_().byKey.values()].filter(e => e.caseNumber === clean).map(e => webEmail_(e, me)).reverse() };
}

function webEmail_(entry, me) {
  const [kind, start] = kinds_().find(([, text]) => entry.status.startsWith(text)) || ['done', ''];
  return {
    key: entry.key, date: text_(entry.date, 'yyyy-MM-dd HH:mm'), subject: entry.subject, people: entry.people, caseNumber: entry.caseNumber,
    link: entry.savedIn, deadline: text_(entry.deadline, 'yyyy-MM-dd'), kind, note: entry.status.slice(start.length), mine: entry.mailbox === me,
  };
}
const kindOf_ = status => (kinds_().find(([, text]) => status.startsWith(text)) || ['done'])[0];
// A function, because Apps Script may load this file before Code.gs, where the statuses are.
const kinds_ = () => [['done', DONE], ['case', CHECK_CASE], ['deadline', CHECK_DEADLINE], ['skipped', SKIPPED], ['working', WORKING], ['failed', FAILED]];

function webSetUp() {
  checkAllowed_();
  setUp();
  return { data: webData() };
}

function webFile() {
  checkAllowed_();
  const count = isOwner_() ? fileNewEmails() : null; // someone else's decision is carried out by the owner's next check
  return { count, data: webData() };
}

/** The start of the email, so a person can decide without opening Gmail. */
function webPreview(key) {
  checkAllowed_();
  const entry = findEntry_(key);
  if (entry.mailbox !== me_() || !isOwner_()) return { text: '', note: 'other mailbox' };
  const message = GmailApp.getMessageById(entry.gmailId);
  return { text: message.getPlainBody().trim().slice(0, PREVIEW_LENGTH), files: message.getAttachments({ includeInlineImages: false }).map(f => f.getName()) };
}

/**
 * A person chose the case, or corrects it. Works for waiting mail and for mail that was filed in the wrong case.
 * seen is what the page showed: kind and case, so a stale page cannot undo a colleague's choice.
 */
function webSetCase(key, number, remember, seen) {
  checkAllowed_();
  let waiting = false, later = false;
  withLock_(() => {
    const entry = findEntry_(key);
    checkSeen_(entry, seen);
    const chosen = readCases_().find(c => c.number === number);
    if (!chosen) throw new Error('This case is not in the list.');
    waiting = !['done', 'deadline'].includes(kindOf_(entry.status));
    later = !isOwner_() && !isUsable_(chosen.folderId);
    // Filed mail can wait for a folder the owner's run will make, but not for a broken link.
    if (!waiting && !isOwner_() && !isUsable_(chosen.folderId) && (chosen.folderId || !chosen.client)) throw new Error('The folder of this case cannot be opened. Ask the owner.');
    const people = list_(entry.people);
    if (remember && people.length === 1 && !chosen.emails.includes(people[0])) {
      sheet_(CASES).getRange(chosen.row, 3).setValue(plain_([...chosen.emails, people[0]].join(', ')));
    }
    saveRow_(moveToCase_(entry, chosen));
  });
  if (waiting) return webFile();
  return { count: later ? null : 0, data: webData() }; // null: the page says the copy moves at the owner's next check
}

/** Spam, or mail that belongs to no case. The copy in "Needs checking" goes to the trash; the email stays in Gmail. */
function webNotNeeded(key, seen) {
  checkAllowed_();
  withLock_(() => {
    const entry = findEntry_(key);
    checkSeen_(entry, seen);
    if (kindOf_(entry.status) !== 'case') throw new Error('This email was already handled.');
    if (entry.deadline) removeDeadline_(entry);
    const row = { ...entry, caseNumber: '', deadline: '', status: SKIPPED + DECIDED };
    // Only the owner can trash the owner's copy. For anyone else the link stays, and the owner's next run trashes it.
    if (isOwner_()) dismiss_(row); else saveRow_(row);
  });
  return { data: webData() };
}

/** After three failed tries: try once more now. */
function webRetry(key) {
  checkAllowed_();
  withLock_(() => { saveRow_({ ...findEntry_(key), tries: 0 }); });
  return webFile();
}

/** Adds a case, and files the email it was made for (key). The normal run makes the folder. */
function webAddCase(number, client, emails, key, seen) {
  checkAllowed_();
  let waiting = !!key;
  withLock_(() => {
    checkSetUp_();
    const clean = caseNumber_(number);
    const { pattern } = readSettings_();
    const numbers = readCases_().map(c => c.number);
    if (!pattern.whole.test(clean)) {
      const example = numbers.find(n => pattern.whole.test(n)) || nextNumber_(numbers, pattern);
      throw new Error(example ? 'The case number must look like ' + example + '.' : 'The case number does not fit the pattern in Settings.');
    }
    if (numbers.includes(clean)) throw new Error('This case number is already used.');
    if (key) checkSeen_(findEntry_(key), seen);
    if (key && kindOf_(findEntry_(key).status) !== 'case') throw new Error('This email was already handled.');
    const row = [plain_(clean), ...checkClient_(client, emails)];
    const sheet = sheet_(CASES);
    sheet.getRange(newRow_(sheet), 1, 1, 3).setValues([row]);
    if (key) saveRow_({ ...findEntry_(key), caseNumber: clean });
    else waiting = placesWaiting_();
  });
  return waiting ? webFile() : { data: webData() };
}

/** Corrects the client's name or addresses. The number stays, because emails and folders use it. */
function webEditCase(number, client, emails) {
  checkAllowed_();
  let waiting = false;
  withLock_(() => {
    const found = readCases_().find(c => c.number === number);
    if (!found) throw new Error('This case is not in the list.');
    sheet_(CASES).getRange(found.row, 2, 1, 2).setValues([checkClient_(client, emails)]);
    waiting = placesWaiting_();
  });
  return waiting ? webFile() : { data: webData() };
}

function checkClient_(client, emails) {
  const name = String(client).trim(), addresses = list_(emails);
  if (!name) throw new Error('Enter the client name.');
  if (name.length > LONGEST) throw new Error('The client name is too long.');
  if (addresses.some(a => a.length > LONGEST)) throw new Error('An email address is too long.');
  if (addresses.some(a => !/^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(a))) throw new Error('Check the email address.');
  return [plain_(name), plain_(addresses.join(', '))];
}

/** A person entered, changed or removed ('') the date. */
function webSetDeadline(key, date) {
  checkAllowed_();
  withLock_(() => {
    const entry = findEntry_(key);
    if (!['done', 'deadline'].includes(kindOf_(entry.status))) throw new Error('Choose the case first.');
    if (date) {
      const [year, month, day] = String(date).split('-').map(Number);
      if (isoDate_(year, month, day) !== date) throw new Error('Check the date.');
      if (date < format_(new Date(), 'yyyy-MM-dd')) throw new Error('This date is in the past.');
    }
    const thread = entry.deadline ? removeDeadline_(entry) : '';
    if (date) addDeadline_(entry, date, thread);
    saveRow_({ ...entry, deadline: date || '', status: DONE });
  });
  return { data: webData() };
}

function webAutomatic(on) {
  checkAllowed_();
  if (on) startAutoRun(); else stopAutoRun();
  return { data: webData() };
}

function withLock_(work) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(PAGE_LOCK_WAIT)) throw new Error('Another run is still working. Try again in a minute.');
  try { work(); SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
}

function findEntry_(key) {
  const entry = readLog_().byKey.get(String(key));
  if (!entry) throw new Error('This email is not in the log.');
  return entry;
}

function checkSeen_(entry, seen) {
  if (seen !== undefined && seen !== kindOf_(entry.status) + ' ' + entry.caseNumber) throw new Error('This email was changed in the meantime.');
}

/** True when the case list now places waiting mail, so the owner's check has something to file. */
const placesWaiting_ = () => { const cases = readCases_(); return [...readLog_().byKey.values()].some(e => fitsNow_(e, cases)); };

/** '' when Settings cannot be read: the person types the number. */
function suggestNumber_(numbers) {
  try { return nextNumber_(numbers, readSettings_().pattern); } catch (error) { return ''; }
}

/** Next case number of the same shape. */
function nextNumber_(numbers, pattern) {
  const year = format_(new Date(), 'yyyy');
  const last = numbers.filter(n => pattern.whole.test(n)).map(n => n.match(/^(.*?)(\d+)$/)).filter(Boolean)
    .sort((a, b) => a[1] === b[1] ? Number(a[2]) - Number(b[2]) : a[1] < b[1] ? -1 : 1).pop();
  if (!last) return pattern.whole.test('H-' + year + '-001') ? 'H-' + year + '-001' : ''; // the first case, in the pattern Set up writes
  const [, head, digits] = last;
  // A number that carries the year starts again at 1 in a new year: H-2027-001 after H-2026-120.
  const thisYear = head.replace(/(?<!\d)20\d{2}(?!\d)/, found => found < year ? year : found);
  const next = thisYear !== head ? thisYear + '1'.padStart(digits.length, '0') : head + String(Number(digits) + 1).padStart(digits.length, '0');
  return pattern.whole.test(next) ? next : '';
}

/** Set the script property PAGE_URL to the /exec address: without it Google may give the /dev one, which only editors can open. */
const pageUrl_ = () => property_('PAGE_URL') || ScriptApp.getService().getUrl();

/** Menu item: a link to the page. */
function openPage() {
  const url = pageUrl_();
  const page = HtmlService.createHtmlOutput('<p style="font:16px sans-serif">' + (url ? '<a target="_blank" href="' + url + '">Open the page</a>' : 'Deploy the web page first.') + '</p>').setWidth(260).setHeight(80);
  SpreadsheetApp.getUi().showModalDialog(page, 'Case mail');
}
