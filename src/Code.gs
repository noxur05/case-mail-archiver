/**
 * Files Gmail into case folders, logs to the Sheet, adds deadlines to Calendar. Only the owner's mailbox is read.
 */
const TZ = 'Asia/Tokyo';
const ROOT_FOLDER = '案件アーカイブ Case archive';
const CALENDAR = '期限 Deadlines';
const REVIEW_FOLDER = '00_要確認 Needs checking';
const ALERT_SUBJECT = '[Case archive] ';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MAX_EMAILS = 50;          // per run; the rest wait for the next run
const MAX_RUN_MS = 4.5 * MINUTE; // Google stops a script after 6 minutes
const MAX_TRIES = 3;            // then a person gets an alert, and the script tries once an hour
const LAST_TRY = 24;            // then it stops trying
const LOOK_BACK = 14 * DAY;
const RECENT_MEETING = 60 * DAY;
const LOCK_WAIT = 5000;         // ms; the timer gives up fast, because its next run is 5 minutes away

const CASES = { name: '案件一覧 Cases', headers: ['案件番号 Case', '依頼者 Client', 'メール Email', 'フォルダ Folder'], widths: [120, 200, 280, 380] };
const LOG = {
  name: '受信記録 Log',
  headers: ['日時 Date', '件名 Subject', '相手 From / to', '案件 Case', '保存先 Saved in', '期限 Deadline', '状態 Status', '回数 Tries', '受信箱 Mailbox', 'Gmail ID', 'Message ID'],
  widths: [130, 280, 220, 110, 300, 100, 330, 70, 200, 130, 200],
};
const SETTINGS = { name: '設定 Settings', headers: ['設定 Setting', '値 Value', '説明 What it does'], widths: [180, 340, 560] };

const DONE = '✅ 完了 Done';
const CHECK_CASE = '⚠️ 案件を確認 Check case: ';
const CHECK_DEADLINE = '⚠️ 期限を確認 Check deadline: ';
const SKIPPED = '➖ 対象外 Not filed: ';
const DECIDED = 'a person decided';
const WORKING = '⏳ 処理中 Working';
const FAILED = '❌ エラー Error: ';
const NO_ALERT = '\nalert not sent: '; // a second line in the status, so a person sees it on the page

function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu('📁 Archive')
    .addItem('Check new mail', 'fileNow')
    .addItem('Open the web page', 'openPage')
    .addSeparator()
    .addItem('Run every 5 minutes (my mailbox)', 'startAutoRun')
    .addItem('Stop automatic run (my mailbox)', 'stopAutoRun')
    .addSeparator()
    .addItem('Set up', 'setUp')
    .addToUi();
  if (typeof addTestMenu_ === 'function') addTestMenu_(ui); // only while TestData.gs is in the project
}

// ================================================================ main job

/** For the menu, which shows nothing by itself: says what happened. */
function fileNow() {
  if (property_('owner') && !isOwner_()) { toast_('Only the mail of the owner is checked. Your own mail is never read.'); return; }
  const count = fileNewEmails();
  toast_(count === null ? 'Another run is still working. Try again in a minute.'
    : count ? count + ' email(s) handled. See the log.' : 'Nothing new.');
}

/** Returns how many emails were handled, or null if another run holds the lock. */
function fileNewEmails() {
  // Before the lock: a stranger calling this in a loop on a public page must not keep the owner's timer out.
  if (property_('owner') && !isOwner_()) return 0;
  const started = Date.now();
  const lock = LockService.getScriptLock(); // one run at a time, for all users
  if (!lock.tryLock(LOCK_WAIT)) return null;
  try {
    checkSetUp_();
    if (!isOwner_()) return 0; // only the owner's mailbox is read
    makeCaseFolders_();
    const run = { me: me_(), settings: readSettings_(), cases: readCases_(), log: readLog_(), count: 0, done: new Set() };
    run.hasRoom = () => run.count < MAX_EMAILS && Date.now() - started < MAX_RUN_MS;
    finishOldWork_(run, true);  // what a person just decided
    fileNewMail_(run, started); // then new mail, so old problems never block it
    finishOldWork_(run);
    return run.count;
  } finally {
    lock.releaseLock();
  }
}

/** Emails that failed, stopped halfway, or were waiting for a person. */
function finishOldWork_(run, onlyDecided) {
  const casesNow = JSON.stringify(run.cases.map(c => [c.number, c.emails]));
  const casesText = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, casesNow, Utilities.Charset.UTF_8));
  const casesChanged = userProperty_('cases') !== casesText;
  const hourPassed = Date.now() - Number(userProperty_('slowTry') || 0) >= HOUR;
  // Saved first: a run that runs out of room must not make the hourly tries happen every 5 minutes.
  if (hourPassed && !onlyDecided) setUserProperty_('slowTry', String(Date.now()));

  for (const entry of [...run.log.byKey.values()].filter(e => e.mailbox === run.me && !run.done.has(e.key))) {
    const working = entry.status.startsWith(WORKING);
    const unfinished = working || entry.status.startsWith(FAILED);
    const waiting = entry.status.startsWith(CHECK_CASE) || entry.status.startsWith(SKIPPED);
    const chosen = waiting && run.cases.find(c => c.number === entry.caseNumber); // a person chose the case
    // A colleague said "not a case". Only the owner can trash the owner's copy.
    const dismissed = entry.status === SKIPPED + DECIDED && !entry.caseNumber && !!entry.savedIn;
    const ready = unfinished ? entry.tries < MAX_TRIES || (entry.tries < LAST_TRY && (hourPassed || (working && entry.tries === MAX_TRIES)))
      : chosen || dismissed || (casesChanged && fitsNow_(entry, run.cases));
    if (!ready || (onlyDecided && !chosen && !dismissed)) continue;
    if (!run.hasRoom()) return;
    if (dismissed) { tryLater_(() => dismiss_(entry)); continue; }

    let message;
    try {
      if (working && entry.tries === MAX_TRIES) throw new Error('stopped ' + MAX_TRIES + ' times');
      message = GmailApp.getMessageById(entry.gmailId);
    } catch (error) { // Gmail may be down for a moment, so this counts as one try
      if (chosen) {
        // Deleted for good: file what was saved. Any other error passes, and the next run tries again.
        if (isGone_(error)) {
          tryLater_(() => saveRow_(isUsable_(idFromLink_(entry.savedIn)) ? { ...moveToCase_(entry, chosen), status: DONE }
            : { ...entry, caseNumber: '', status: SKIPPED + 'the email was deleted in Gmail' }));
        }
        continue;
      }
      if (!unfinished) continue;
      entry.status = failed_(error.message, entry.status);
      if (!working || entry.tries < MAX_TRIES) entry.tries++;
      saveRow_(entry);
      if (entry.tries === MAX_TRIES) sendAlert_(entry, run.settings);
      continue;
    }
    if (!message.isInTrash() || chosen) handle_(message, entry, run);
    // Without the case the script chose, or the next run would take it for a person's choice and file it after all.
    else if (unfinished) saveRow_({ ...entry, caseNumber: '', status: SKIPPED + 'the email was deleted in Gmail' });
  }
  if (onlyDecided) return;
  setUserProperty_('cases', casesText);
}

/** True if the logged addresses now match one case. Uses only the log, so a long list costs almost nothing. */
function isKnownNow_(entry, cases) {
  const people = list_(entry.people);
  return cases.filter(c => c.emails.some(rule => people.some(person => fits_(person, rule)))).length === 1 || cases.some(c => entry.status.includes(c.number));
}

/** Waiting mail that nobody decided, and that the case list now places. */
const fitsNow_ = (entry, cases) => (entry.status.startsWith(CHECK_CASE) || entry.status.startsWith(SKIPPED))
  && !entry.caseNumber && !entry.status.includes(DECIDED) && isKnownNow_(entry, cases);

/** Drive or Calendar may fail for a moment. The log is unchanged, so the next run tries again, and other mail is not blocked. */
const tryLater_ = work => { try { work(); } catch (error) { console.error(error.message); } };

/** Gmail's error for an email deleted for good. */
const isGone_ = error => /not found|invalid argument/i.test(error.message);

/** The note of a failed alert stays until the email is filed: no second alert comes, so the page must keep showing it. */
const alertNote_ = status => status.includes(NO_ALERT) ? status.slice(status.indexOf(NO_ALERT)) : '';
const failed_ = (message, before) => FAILED + message + alertNote_(before);

/** "Not a case": the copy goes to the trash. Only the owner can trash it, so a colleague's choice waits for the owner's run. */
function dismiss_(entry) {
  const savedId = idFromLink_(entry.savedIn);
  if (isUsable_(savedId)) DriveApp.getFolderById(savedId).setTrashed(true);
  saveRow_({ ...entry, savedIn: '' });
}

/**
 * Reads the mailbox forward in time, one day at a time, and remembers how far it got.
 * So a normal run is short, and a start date years ago also works: it takes more runs.
 */
function fileNewMail_(run, started) {
  const start = run.settings.start.getTime();
  if (userProperty_('start') !== String(start)) { // first run, or someone changed the start date
    setUserProperty_('start', String(start));
    setUserProperty_('readUntil', String(start));
  }
  let from = Number(userProperty_('readUntil'));
  while (from < started) {
    const to = Math.min(from + DAY, started);
    // One hour of overlap, because Gmail search can be late. The log stops anything being filed twice.
    const messages = newMessages_(Math.max(start, from - HOUR), to === started ? null : to, run);
    if (!fileAll_(messages, run)) return;
    setUserProperty_('readUntil', String(to));
    from = to;
    if (!run.hasRoom()) return;
  }

  // Once a day, look back again: someone may have moved an email out of Spam.
  const today = format_(new Date(started), 'yyyy-MM-dd');
  if (userProperty_('lookedBack') === today) return;
  if (!userProperty_('lookedBack') || fileAll_(newMessages_(Math.max(start, started - LOOK_BACK), null, run), run)) setUserProperty_('lookedBack', today);
}

/** Returns false when there was no room for all of them. */
function fileAll_(messages, run) {
  for (const message of messages) {
    if (!run.hasRoom()) return false;
    if (run.log.gmailIds.has(message.getId())) continue;
    const logged = run.log.byKey.get(key_(message));
    if (logged && logged.mailbox !== run.me) continue; // filed from another mailbox: an earlier owner, or an older version that read several
    // Two different emails with the same Message-ID are rare, but neither may be lost.
    handle_(message, null, run, logged ? key_(message) + ' ' + message.getId() : key_(message));
  }
  return true;
}

function newMessages_(after, before, run) {
  const start = run.settings.start.getTime();
  return search_(after, before, run.settings.search)
    .filter(m => !run.log.gmailIds.has(m.getId()) && m.getDate().getTime() >= start && !m.isDraft() && !m.isInTrash())
    .filter(m => !(isOffice_(address_(m.getFrom()), run) && m.getSubject().startsWith(ALERT_SUBJECT)))
    .sort((a, b) => a.getDate() - b.getDate());
}

function search_(after, before, extra) {
  const query = ['after:' + Math.floor(after / 1000), before ? 'before:' + Math.ceil(before / 1000) : '', extra].filter(Boolean).join(' ');
  const messages = [];
  for (let page = 0; ; page += 100) {
    const threads = GmailApp.search(query, page, 100);
    GmailApp.getMessagesForThreads(threads).forEach(list => messages.push(...list));
    if (threads.length < 100) return messages;
  }
}

/** Does everything for one email. A bad email is written in the log and does not stop the others. */
function handle_(message, earlier, run, key) {
  run.count++;
  const row = {
    date: format_(message.getDate(), 'yyyy-MM-dd HH:mm'), subject: message.getSubject().trim() || '(件名なし no subject)',
    people: '', caseNumber: '', savedIn: '', deadline: '', mailbox: run.me, gmailId: message.getId(), key,
    ...earlier, status: WORKING + alertNote_(earlier ? earlier.status : ''),
    tries: earlier && (earlier.status.startsWith(WORKING) || earlier.status.startsWith(FAILED)) ? earlier.tries + 1 : 1,
  };
  saveRow_(row);
  run.log.byKey.set(row.key, row);
  run.log.gmailIds.add(row.gmailId);
  run.done.add(row.key);
  try {
    const match = matchCase_(message, run);
    row.people = match.people.join(', ');
    // A case already in the log wins: a person typed it, or an earlier try chose it.
    const chosen = row.caseNumber ? run.cases.find(c => c.number === row.caseNumber) : match.found;
    row.caseNumber = chosen ? chosen.number : '';

    const reason = !chosen && match.unknown && !row.savedIn ? whyNotFiled_(message, match, run) : '';
    if (reason) {
      row.status = SKIPPED + reason;
    } else {
      const parent = chosen ? caseFolder_(chosen) : run.review = run.review || getFolder_(root_(), REVIEW_FOLDER);
      saveEmail_(message, row, parent, !earlier);
      const deadline = isAutoReply_(message) ? {} : findDeadline_(newText_(message), message.getDate());
      if (deadline.text) {
        addDeadline_(row, deadline.text, message.getThread().getId());
        row.deadline = deadline.text;
      }
      row.status = !chosen ? CHECK_CASE + (match.problem || 'the case is not in the list')
        : deadline.problem ? CHECK_DEADLINE + deadline.problem : DONE;
    }
  } catch (error) {
    row.status = failed_(error.message, earlier ? earlier.status : '');
  }
  saveRow_(row);
  if (row.status.startsWith(FAILED) && row.tries === MAX_TRIES) sendAlert_(row, run.settings);
}

function sendAlert_(row, settings) {
  const status = row.status.split(NO_ALERT)[0]; // a note from an earlier alert, after "Try again", is replaced
  try {
    GmailApp.sendEmail(settings.alert, ALERT_SUBJECT + 'An email could not be filed',
      'Please file this email by hand:\n\n' + row.subject + '\n' + row.date + '\n' + status + '\n\nLog: ' + book_().getUrl());
    if (status === row.status) return;
    row.status = status;
  } catch (error) {
    console.error('Alert not sent: ' + error.message);
    row.status = status + NO_ALERT + error.message;
  }
  saveRow_(row);
}

// ================================================================ which case?

/** The case number decides. Without one, the other side's address decides. Anything unclear goes to a person. */
function matchCase_(message, run) {
  const body = message.getPlainBody();
  const people = otherSide_(message, body, run);
  return { people, ...findCase_(message.getSubject() + '\n' + body, people, run.cases, run.settings.pattern) };
}

function findCase_(text, people, cases, pattern) {
  const clean = text.normalize('NFKC').toUpperCase();
  const numbers = [...new Set(clean.match(pattern.find) || [])];
  const byAddress = cases.filter(c => c.emails.some(rule => people.some(person => fits_(person, rule))));

  if (numbers.length > 1) return { problem: 'more than one case number' };
  if (numbers.length === 1) {
    const found = cases.find(c => c.number === numbers[0]);
    if (!found) return { problem: numbers[0] + ' is not in the list' };
    if (byAddress.length && !byAddress.includes(found)) return { problem: 'case number and address do not match' };
    return { found };
  }
  if (byAddress.length === 1) return { found: byAddress[0] };
  if (byAddress.length) return { problem: 'this address has several cases' };
  return { problem: 'unknown address, no case number', unknown: true };
}

/**
 * Incoming mail: the sender. Outgoing mail: the people outside the office it was sent to.
 * Mail that stays inside the office, such as a forward to a colleague: the "From:" line of the original email.
 */
function otherSide_(message, body, run) {
  const sender = address_(message.getFrom());
  if (!isOffice_(sender, run)) return [sender];
  const outside = list => [...new Set(list)].filter(a => a && !isOffice_(a, run));
  const recipients = outside([message.getTo(), message.getCc(), message.getBcc()].flatMap(recipients_));
  return recipients.length ? recipients : outside((body.match(/^[>\s*]*(?:From|差出人)[\s*]*[:：].*$/gim) || []).map(address_));
}

/** Newsletters, system mail and internal chat stay in Gmail. They are still in the log, so nothing disappears. */
function whyNotFiled_(message, match, run) {
  if (!match.people.length) return 'internal mail without a case number';
  if (isOffice_(address_(message.getFrom()), run)) return '';
  // A shared office address such as info@ is a mailing list too, but new clients write there.
  const listId = String(message.getHeader('List-ID')).toLowerCase();
  if (run.settings.office.some(rule => listId.includes(rule.split('@')[1] + '>'))) return '';
  const automatic = message.getHeader('List-Unsubscribe') || isAutomatic_(message)
    || /^(?:bulk|list|junk)$/i.test(message.getHeader('Precedence')) || /^(?:no-?reply|do-?not-?reply|mailer-daemon)/i.test(match.people[0]);
  return automatic ? 'newsletter or automatic mail' : '';
}

/** Out-of-office replies: "back by January 20" is no deadline. Other mail a program wrote, such as a court notice, keeps its dates. */
const isAutoReply_ = message => /^auto-replied/i.test(message.getHeader('Auto-Submitted')) || /^auto_reply$/i.test(message.getHeader('Precedence'))
  || /^[\s[【(]*(?:automatic reply|auto[- ]?reply|out of (?:the )?office|自動返信|自動応答|不在(?:通知|のお知らせ|のご連絡))/i.test(message.getSubject().normalize('NFKC'));
/** Mail a program wrote. From a sender that matches no case, it is logged but not saved. */
const isAutomatic_ = message => /^auto-(?!.*\bno\b)/i.test(message.getHeader('Auto-Submitted')) || isAutoReply_(message);

const isOffice_ = (address, run) => run.settings.office.some(rule => fits_(address, rule));
/** A rule is one address, or a whole domain such as @example.com. */
const fits_ = (address, rule) => rule.startsWith('@') ? address.endsWith(rule) : address === rule;
// Brackets end an address: Outlook writes "Tanaka [mailto:c@example.com]".
const addresses_ = text => (String(text).match(/[^\s<>"',;:：[\]()]+@[^\s<>"',;[\]()]+/g) || []).map(a => a.toLowerCase().replace(/\.+$/, ''));
/**
 * The address of one person: the one in <…> when there is one, because the name before it can hold a fake address.
 * Without <…>, comments in (…) are left out and the first address counts.
 */
const address_ = text => {
  const angle = String(text).match(/<([^<>]*)>[^<>]*$/);
  return addresses_(angle ? angle[1] : String(text).replace(/\([^()]*\)/g, ' '))[0] || '';
};
/** One address per recipient. Quoted names are removed first, because they can hold commas and fake addresses. */
const recipients_ = text => String(text).replace(/"(?:[^"\\]|\\.)*"/g, '').split(/[,;]/).map(address_).filter(Boolean);

// ================================================================ which deadline?

/**
 * Finds the deadline, hearing or meeting date in an email. A date counts only next to a word that explains it:
 * 提出期限：令和9年1月20日, 2027年1月20日までに, due January 20, 2027, hearing on 20 January 2027.
 * Returns { text } when there is exactly one good date, { problem } when a person must check, {} when there is none.
 */
function findDeadline_(body, received) {
  // Quoted older mail is ignored: its dates were handled when that email arrived.
  const lines = body.normalize('NFKC').split('\n').filter(line => !line.trim().startsWith('>'));
  const today = format_(received, 'yyyy-MM-dd');

  const deadlineWord = '(?:期限|締切|締め切り|〆切|期日|\\bdue(?: date)?|\\bdeadline|\\bby|\\bno later than)';
  const meetingWord = '(?:口頭弁論|弁論準備手続|打合せ|打ち合わせ|会議|面談|\\bhearing|\\bmeeting|\\bappointment|\\btrial)';
  const weekday = '(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\\b\\.?';
  const gap = '\\s*(?:の?(?:日時|日程|日))?\\s*(?:は|is|will be|has been)?\\s*(?:scheduled|held|set)?\\s*(?:(?:\\d{1,2}(?::\\d{2})?\\s*(?:[ap]\\.?m\\.?)?|noon)\\s+(?=on\\b))?(?:on|by|for|:)?\\s*(?:' + weekday + ',?\\s+)?';
  const months = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
  const time = '\\s*(?:\\([^)]{1,3}\\))?\\s*(?:(?:午前|午後)?\\s*\\d{1,2}(?:時(?:半|\\d{1,2}分)?|:\\d{2}))?\\s*';
  const until = '(?:まで|迄|必着)';
  const numeric = '(?<reiwa>令和)?\\s*(?<y>\\d{1,4}|元)\\s*[年/.-]\\s*(?<m>\\d{1,2})\\s*[月/.-]\\s*(?<d>\\d{1,2})(?!\\d)日?';
  const formats = [numeric, '(?<m>' + months + ')[a-z]*\\.?\\s+(?<d>\\d{1,2})(?:st|nd|rd|th)?,?\\s+(?<y>\\d{4})', '(?<d>\\d{1,2})(?:st|nd|rd|th)?\\s+(?<m>' + months + ')[a-z]*\\.?,?\\s+(?<y>\\d{4})'];
  const shortDate = '(?:\\d{1,2}月\\s*\\d{1,2}日|\\d{1,2}/\\d{1,2}|(?:' + months + ')[a-z]*\\.?\\s+\\d{1,2}\\b|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:' + months + ')[a-z]*\\b)';
  const plain = names => names.replace(/\(\?<\w+>/g, '(?:');
  const named = /期限|締切|締め切り|〆切|期日|\bdue\b(?!\s+(?:to|diligence|course|respect|process)\b)|\bdeadline\b/i;
  const monthNumber = name => Number(name) || months.split('|').indexOf(name.toLowerCase()) + 1;

  // Office holidays and contract periods are not deadlines: 12月29日から1月3日まで休業.
  // Only a word for time off or a date that starts a range makes a period, so "受領してから" and "9:00~17:00" do not.
  const period = new RegExp('休業|休暇|お休み|不在|期間|(?:\\d日|\\d{1,2}[/.-]\\d{1,2})' + time + '(?:から|~|〜)');
  const isPeriod = line => /まで|迄/.test(line) && period.test(line);
  const text = lines.filter(line => !isPeriod(line)).join('\n');
  // A deadline inside such a line cannot be told apart from the period, so a person reads it. までに is "by", まで only "until".
  const anyDate = new RegExp(formats.map(plain).join('|') + '|' + shortDate, 'i');
  const asks = new RegExp(meetingWord + '|\\bby\\b|\\bno later than|までに|迄に|必着', 'i');
  const hidden = lines.filter(isPeriod).some(line => (named.test(line) || asks.test(line)) && anyDate.test(line));

  const read = patterns => patterns.flatMap(pattern => [...text.matchAll(new RegExp(pattern, 'gi'))])
    .filter(({ groups: g }) => g.reiwa || g.y === '元' || g.y.length === 4)
    .map(({ groups: g }) => isoDate_(g.reiwa || g.y === '元' ? 2018 + (g.y === '元' ? 1 : Number(g.y)) : Number(g.y), monthNumber(g.m), Number(g.d)));

  const deadlines = read([...formats.map(f => deadlineWord + gap + f), numeric + time + until]);
  const meetings = read(formats.map(f => meetingWord + gap + f)).filter(date => date >= today); // a past meeting is no problem
  const dates = [...new Set([...deadlines, ...meetings])];

  // Something that looks like a deadline, but not a full date: 1月20日までに, 1/20必着, due January 20, by Friday, 提出期限は来週金曜日.
  const rest = text.replace(new RegExp([...formats.map(f => '(?:' + deadlineWord + '|' + meetingWord + ')' + gap + plain(f)), plain(numeric) + time + until].join('|'), 'gi'), ' ');
  const unclear = [
    shortDate + time + until,
    '(?:' + deadlineWord + '|\\bbefore|\\buntil)' + gap + shortDate,
    '\\b(?:by|before)\\s+(?:' + weekday + '|tomorrow|next week|the end of)',
    '(?:今週|来週|今月|来月|明日|本日|[月火水木金土日]曜日?)[^\\n]{0,6}(?:まで|迄)',
    '(?:期限|締切|締め切り|〆切|期日|\\bdue date|\\bdeadline)\\s*(?:は|:|is\\b)(?!\\s*(?:厳守|必ず|守))',
  ].some(pattern => new RegExp(pattern, 'i').test(rest));
  // A meeting without a year counts only when it is not one from the last two months: "Thank you for the meeting on December 1".
  const meetingSoon = [...rest.matchAll(new RegExp(meetingWord + gap + '(?:(?<m>\\d{1,2})月\\s*(?<d>\\d{1,2})日|(?<en>' + months + ')[a-z]*\\.?\\s+(?<ed>\\d{1,2})\\b)', 'gi'))].some(({ groups: g }) => {
    const date = isoDate_(Number(today.slice(0, 4)), monthNumber(g.m || g.en), Number(g.d || g.ed));
    return date >= today || date < format_(new Date(received.getTime() - RECENT_MEETING), 'yyyy-MM-dd');
  });
  const changed = text.replace(/住所変更|変更点|変更契約|all due respect/g, '').split('\n').some(line =>
    /取消|取り消|取りやめ|中止|延期|変更|\bcancel|\bpostpone|\breschedul|\bmoved\b/i.test(line) && (named.test(line) || new RegExp(meetingWord + '|' + formats.map(plain).join('|') + '|' + shortDate, 'i').test(line)));

  if (changed) return { problem: 'a date was changed or cancelled' };
  if (dates.length > 1) return { problem: 'more than one date' };
  if (unclear || meetingSoon || hidden) return { problem: 'no clear date' };
  if (dates.length === 1) {
    if (!dates[0]) return { problem: 'not a real date' };
    if (dates[0] < today) return { problem: 'the date is in the past' };
    return { text: dates[0] };
  }
  return named.test(text.replace(/all due respect/gi, '')) ? { problem: 'no clear date' } : {};
}

/** The new part of the email. A reply repeats older mail below, and its dates were handled when that email arrived. */
function newText_(message) {
  const body = message.getPlainBody();
  // Ｒｅ： and "[H-2026-001] RE:" are replies too, and so are the German AW: and the Nordic SV:.
  if (!/^\s*(?:[[【][^\]】]*[\]】]\s*)*(?:re|aw|sv|返信)\s*(?:\[\d+\])?\s*:/i.test(message.getSubject().normalize('NFKC'))) return message.getSubject() + '\n' + body;
  const old = body.search(/^[ \t]*-{2,}\s*(?:original message|元のメッセージ)|^[ \t*]*(?:From|差出人)[ \t*]*[:：].*\r?\n[ \t*]*(?:Sent|Date|送信日時|日時|日付)[ \t*]*[:：]/im);
  return old >= 0 ? body.slice(0, old) : body;
}

/** '2027-01-20', or '' for impossible dates such as February 30. */
function isoDate_(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = year >= 2000 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? date.toISOString().slice(0, 10) : '';
}

/**
 * One event per thread, case and day: a reply that repeats the date joins the event of the first email.
 * Each email on it has its own tag, so a retry or a change finds the event again and never adds a second one.
 */
function addDeadline_(row, text, thread) {
  const events = calendar_().getEventsForDay(day_(text));
  let own = events.find(event => carries_(event, row.key));
  thread = thread || (own ? own.getTag('thread') : threadOf_(row)) || ''; // a date typed on the page comes without the thread
  if (own && mailsOn_(own) > 1) {
    if ((own.getTag('case') || '') === row.caseNumber) return;
    leave_(own, row.key); // moved to another case: the other emails keep the event
    own = null;
  }
  const shared = thread && events.find(event => event !== own && event.getTag('thread') === thread && (event.getTag('case') || '') === row.caseNumber);
  if (shared) {
    if (own) own.deleteEvent();
    shared.setTag(mailTag_(row.key), mailInfo_(row));
    return;
  }
  const title = eventTitle_(row.caseNumber, row.subject);
  if (own) {
    own.setTitle(title);
    if (row.caseNumber) own.setTag('case', row.caseNumber);
    return;
  }
  if (text < format_(new Date(), 'yyyy-MM-dd')) return; // old mail filed late: the log keeps the date, the calendar gets only dates to come
  const event = calendar_().createAllDayEvent(title, day_(text), { description: row.savedIn });
  if (thread) event.setTag('thread', thread);
  if (row.caseNumber) event.setTag('case', row.caseNumber);
  event.setTag(mailTag_(row.key), mailInfo_(row));
  event.addPopupReminder(15 * 60);            // 9:00 the day before
  event.addPopupReminder((2 * 24 + 15) * 60); // 9:00 three days before
}

/** The email's Gmail thread, read only from the owner's own mailbox; '' for anyone else or a deleted email. */
function threadOf_(entry) {
  if (!isOwner_() || entry.mailbox !== me_()) return '';
  try { return GmailApp.getMessageById(entry.gmailId).getThread().getId(); } catch (error) { return ''; }
}

/** Takes the email off its event. Returns the event's thread, so a new date for the email can join it again. */
function removeDeadline_(entry) {
  const event = findEvent_(entry.key, text_(entry.deadline, 'yyyy-MM-dd'));
  if (!event) return '';
  const thread = event.getTag('thread') || '';
  leave_(event, entry.key);
  return thread;
}

/** The event goes when its last email leaves it. Otherwise it shows an email that is still on it. */
function leave_(event, key) {
  if (event.getTag(mailTag_(key))) event.deleteTag(mailTag_(key));
  if (event.getTag('mailId') === key) event.deleteTag('mailId');
  if (!mailsOn_(event)) return event.deleteEvent();
  const other = event.getAllTagKeys().find(name => name.startsWith('mail:'));
  if (!other) return; // an old mailId event
  const [subject, link] = JSON.parse(event.getTag(other));
  event.setTitle(eventTitle_(event.getTag('case'), subject));
  event.setDescription(link);
}

// Events made before events were shared carry their one email in the tag mailId.
const carries_ = (event, key) => !!event.getTag(mailTag_(key)) || event.getTag('mailId') === key;
const mailsOn_ = event => event.getAllTagKeys().filter(name => name.startsWith('mail:') || name === 'mailId').length;
/** Calendar drops tags with names over 44 characters, and a Message-ID is often longer. */
const mailTag_ = key => 'mail:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, key, Utilities.Charset.UTF_8));
const eventTitle_ = (number, subject) => (number || '案件未定 No case') + ' ' + subject;
/** Subject and folder of each email on a shared event: a tag value holds up to 1024 characters. */
const mailInfo_ = row => JSON.stringify([row.subject.slice(0, 300), row.savedIn]);
const findEvent_ = (key, text) => calendar_().getEventsForDay(day_(text)).find(event => carries_(event, key));
const calendar_ = () => CalendarApp.getCalendarById(property_('calendarId'));
const day_ = text => { const [year, month, day] = text.split('-').map(Number); return new Date(year, month - 1, day); };

// ================================================================ saving to Drive

/** One folder per email: the original message (.eml) and its attachments. Files already there are skipped. */
function saveEmail_(message, row, parent, isNew) {
  const savedId = idFromLink_(row.savedIn);
  const saved = isUsable_(savedId) ? DriveApp.getFolderById(savedId) : null;
  if (saved) saved.moveTo(parent); // from "Needs checking" to its case; no second copy
  const name = format_(message.getDate(), 'yyyy-MM-dd_HHmm') + ' ' + clean_(row.subject) + ' [' + row.gmailId + ']';
  const folder = saved || (isNew ? parent.createFolder(name) : getFolder_(parent, name));
  // In the log before any file: after a run stopped halfway and a change to the case list, the next try finds this folder.
  row.savedIn = folder.getUrl();
  saveRow_(row);
  const save = (file, makeBlob) => { if (isNew || !folder.getFilesByName(file).hasNext()) folder.createFile(makeBlob().setName(file)); };
  save('original.eml', () => Utilities.newBlob(message.getRawContent(), 'message/rfc822'));
  message.getAttachments({ includeInlineImages: false })
    .forEach((file, i) => save((i + 1) + '_' + clean_(file.getName() || 'attachment'), () => file.copyBlob()));
}

function getFolder_(parent, name) {
  const found = parent.getFoldersByName(name);
  while (found.hasNext()) { const folder = found.next(); if (!folder.isTrashed()) return folder; }
  return parent.createFolder(name);
}

/** The case's folder. If someone deleted it, a new one, so nothing is filed into the trash. */
function caseFolder_(chosen) {
  if (!chosen.checked && !isUsable_(chosen.folderId)) {
    const folder = getFolder_(root_(), chosen.number + ' ' + clean_(chosen.client));
    chosen.folderId = folder.getId();
    saveFolderLink_(chosen.number, folder.getUrl());
    // Only the owner makes folders, so filed mail a colleague moved to this case waited for it.
    [...readLog_().byKey.values()].filter(e => e.caseNumber === chosen.number).map(e => idFromLink_(e.savedIn)).filter(isUsable_)
      .forEach(id => DriveApp.getFolderById(id).moveTo(folder));
  }
  chosen.checked = true;
  return DriveApp.getFolderById(chosen.folderId);
}

/** A person chose the case: the saved copy goes to its folder, and the event gets the case number. */
function moveToCase_(entry, chosen) {
  const row = { ...entry, caseNumber: chosen.number };
  const savedId = idFromLink_(entry.savedIn);
  // A folder made by a colleague would belong to them. Without one, the owner's next run makes it and moves the copy.
  if (isUsable_(savedId) && (isOwner_() || isUsable_(chosen.folderId))) DriveApp.getFolderById(savedId).moveTo(caseFolder_(chosen));
  if (entry.deadline) addDeadline_(row, text_(entry.deadline, 'yyyy-MM-dd'));
  return row;
}

/** Finds the row again just before writing: someone may have sorted the sheet in the meantime. */
function saveFolderLink_(number, url) {
  const row = readCases_().find(c => c.number === number);
  if (row) sheet_(CASES).getRange(row.row, 4).setValue(url);
}

/** Safe as a file name. A long name is cut in the middle, so the file type at the end stays. */
function clean_(name) {
  const safe = name.replace(/[\\/:*?"<>|\r\n\t]/g, '_');
  return safe.length > 80 ? safe.slice(0, 65) + '…' + safe.slice(-14) : safe;
}

// ================================================================ setup

/** Creates the folder, the calendar and the sheets. Safe to run many times. */
function setUp() {
  const owner = property_('owner');
  if (owner && owner !== me_()) { checkSetUp_(); toast_('Already set up by ' + owner + '. You can turn on the automatic run.'); return; }
  DriveApp.getRootFolder(); // stops here when Drive is down, so a second archive is never made by mistake
  const sheetId = SpreadsheetApp.getActiveSpreadsheet().getId(); // read before saving the owner, so a user without Sheet access can't become owner
  setProperty_('owner', me_());
  setProperty_('sheetId', sheetId);
  if (!isUsable_(property_('folderId'))) setProperty_('folderId', DriveApp.createFolder(ROOT_FOLDER).getId());
  const calendarId = property_('calendarId');
  if (!calendarId || !CalendarApp.getCalendarById(calendarId)) {
    setProperty_('calendarId', CalendarApp.createCalendar(CALENDAR, { timeZone: TZ }).getId());
  }
  book_().setSpreadsheetTimeZone(TZ);
  [CASES, LOG, SETTINGS].forEach(definition => {
    // A sheet from an older version is kept under another name, and a new one takes its place.
    if (sheet_(definition) && !hasHeaders_(definition)) sheet_(definition).setName(definition.name + ' old ' + format_(new Date(), 'yyyy-MM-dd HH.mm.ss'));
    makeSheet_(definition);
  });
  const settings = sheet_(SETTINGS);
  if (settings.getLastRow() < 2) {
    settings.getRange(2, 1, 5, 3).setValues([
      ['開始 Start', format_(new Date(), 'yyyy-MM-dd HH:mm'), 'Mail before this time is not touched. Set an older date to file old mail too.'],
      ['検索 Gmail search', plain_('-category:promotions -category:social'), 'What to leave out, for example -from:shop.com. Everything else comes in.'],
      ['事務所 Office addresses', me_(), 'Never a client. Separate with commas. A whole domain works too: @example.com'],
      ['案件番号の形 Case number pattern', 'H-\\d{4}-\\d{3}', 'What a case number looks like: H-2026-001'],
      ['通知先 Alert email', me_(), 'Gets an email when something could not be filed after ' + MAX_TRIES + ' tries.'],
    ]);
  }
  checkSetUp_();
  toast_('Set up. Next: add your cases to the Cases sheet.');
}

/** Stops with a clear message instead of filing into the wrong place. */
function checkSetUp_() {
  if (Session.getScriptTimeZone() !== TZ) throw new Error('Set the time zone to Tokyo in Project Settings.');
  if (!property_('owner')) throw new Error('Run Archive > Set up first.');
  const ask = property_('owner') === me_() ? 'Run Archive > Set up again.' : 'Ask ' + (isAllowed_() ? property_('owner') : 'the owner') + ' to share it with you.';
  if (!isUsable_(property_('folderId'))) throw new Error('Cannot open the archive folder. ' + ask);
  if (!CalendarApp.getCalendarById(property_('calendarId'))) throw new Error('Cannot open the deadline calendar. ' + ask);
  [CASES, LOG, SETTINGS].forEach(definition => {
    if (!hasHeaders_(definition)) throw new Error('The sheet "' + definition.name + '" is missing or its first row was changed. Run Archive > Set up.');
  });
}

function hasHeaders_(definition) {
  const sheet = sheet_(definition);
  return !!sheet && sheet.getRange(1, 1, 1, definition.headers.length).getValues()[0].join() === definition.headers.join();
}

/** Each case gets its folder. The link stays in the sheet, so renaming a folder breaks nothing. */
function makeCaseFolders_() {
  readCases_().filter(c => c.client && !c.folderId).forEach(caseFolder_);
}

// ================================================================ sheets

function readSettings_() {
  const [start, search, office, pattern, alert] = sheet_(SETTINGS).getRange(2, 2, 5, 1).getValues().map(row => row[0]);
  const date = typeof start === 'string' ? Utilities.parseDate(start, TZ, 'yyyy-MM-dd HH:mm') : start;
  return { start: date, search: String(search), office: [...list_(office), me_()], pattern: casePattern_(String(pattern).trim()), alert: String(alert).trim() || property_('owner') };
}

/** Read once per run, so a mistake in Settings stops the run with one clear message instead of failing every email. */
function casePattern_(text) {
  let whole = null;
  try { whole = new RegExp('^(?:' + text + ')$', 'i'); } catch (error) { /* not a pattern: same message as an empty one */ }
  if (!whole || whole.test('')) throw new Error('Check the case number pattern in Settings.');
  return { text, whole, find: new RegExp('(?<![A-Z0-9-])(?:' + text + ')(?![0-9-])', 'gi') };
}

function readCases_() {
  return sheet_(CASES).getDataRange().getValues().map((row, i) => ({
    number: caseNumber_(row[0]), client: String(row[1]).trim(), emails: list_(row[2]), folderId: idFromLink_(row[3]), row: i + 1,
  })).slice(1).filter(c => c.number);
}
const list_ = text => String(text).toLowerCase().split(/[\s,、;]+/).filter(Boolean);
const caseNumber_ = value => String(value).normalize('NFKC').trim().toUpperCase();

function readLog_() {
  const entries = sheet_(LOG).getDataRange().getValues().slice(1).filter(r => r[10]).map(r => ({
    date: r[0], subject: String(r[1]), people: String(r[2]), caseNumber: caseNumber_(r[3]), savedIn: String(r[4]), deadline: r[5],
    status: String(r[6]), tries: Number(r[7]), mailbox: String(r[8]), gmailId: String(r[9]).replace(/^id:/, ''), key: String(r[10]).replace(/^id:/, ''),
  }));
  const me = me_();
  const mine = entries.filter(e => e.mailbox === me);
  return { byKey: new Map(entries.map(e => [e.key, e])), gmailIds: new Set(mine.map(e => e.gmailId)) };
}

/** Updates the email's row, or adds one. Saved at once, so the log is right even if the script is stopped. */
function saveRow_(row) {
  const sheet = sheet_(LOG);
  // The "id:" prefix stops Sheets from reading an ID such as 19e45 as a number.
  const index = sheet.getRange(1, 11, sheet.getLastRow(), 1).getValues().findIndex(values => values[0] === 'id:' + row.key);
  sheet.getRange(index < 0 ? newRow_(sheet) : index + 1, 1, 1, LOG.headers.length).setValues([[
    row.date, plain_(row.subject), plain_(row.people), plain_(row.caseNumber), row.savedIn, row.deadline, row.status, row.tries, row.mailbox, 'id:' + row.gmailId, 'id:' + row.key,
  ]]);
  SpreadsheetApp.flush();
}

/** The next empty row. A new sheet has only 1000 rows, so more are added when it is full. */
function newRow_(sheet) {
  const row = sheet.getLastRow() + 1;
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 500);
  return row;
}

/** Text from an email must stay text: never a formula, a number or a date. */
const plain_ = text => text ? "'" + text : '';

function makeSheet_(definition) {
  if (sheet_(definition)) return;
  const sheet = book_().insertSheet(definition.name);
  sheet.getRange(1, 1, 1, definition.headers.length).setValues([definition.headers]).setFontWeight('bold').setBackground('#dbeafe');
  sheet.setFrozenRows(1);
  definition.widths.forEach((width, i) => sheet.setColumnWidth(i + 1, width));
}
const sheet_ = definition => book_().getSheetByName(definition.name);

// ================================================================ automatic run

function startAutoRun() {
  checkSetUp_();
  if (!isOwner_()) throw new Error('Only the owner can turn this on.');
  stopAutoRun();
  ScriptApp.newTrigger('fileNewEmails').timeBased().everyMinutes(5).create();
  toast_('Automatic run is on for ' + me_() + ': every 5 minutes.');
}

/** Google shows each person only their own triggers, so this never stops a colleague's. */
function stopAutoRun() {
  timers_().forEach(t => ScriptApp.deleteTrigger(t));
}
const timers_ = () => ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'fileNewEmails');

// ================================================================ small helpers

/** The same for every copy of an email, in every mailbox, so one email is filed once. */
const key_ = message => (message.getHeader('Message-ID') || message.getId()).trim();
const isUsable_ = id => { try { return !!id && !DriveApp.getFolderById(id).isTrashed(); } catch (error) { return false; } };
const idFromLink_ = link => (String(link || '').match(/folders\/([\w-]+)/) || [])[1] || '';
const root_ = () => DriveApp.getFolderById(property_('folderId'));
const property_ = key => PropertiesService.getScriptProperties().getProperty(key);
const setProperty_ = (key, value) => PropertiesService.getScriptProperties().setProperty(key, value);
const userProperty_ = key => PropertiesService.getUserProperties().getProperty(key);
const setUserProperty_ = (key, value) => PropertiesService.getUserProperties().setProperty(key, value);
/** The person who set up the archive. */
const isOwner_ = () => property_('owner') === me_();
const me_ = () => Session.getEffectiveUser().getEmail().toLowerCase();
const format_ = (date, pattern) => Utilities.formatDate(date, TZ, pattern);
/** Sheets turns a date typed as text into a Date. */
const text_ = (value, pattern) => Object.prototype.toString.call(value) === '[object Date]' ? format_(value, pattern) : String(value);
const book_ = () => SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(property_('sheetId'));
/** A small message in the Sheet. On the web page there is no Sheet to show it in, and that is fine. */
const toast_ = text => { try { book_().toast(text, '📁 Archive', 10); } catch (error) { console.log(text); } };
