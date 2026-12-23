# case-mail-archiver

A Google Apps Script that files a law office's email by case. It runs inside a Google Sheet and needs no server.

Gmail → case folder in Drive → log in the Sheet → deadline in Calendar

- **Incoming and outgoing:** the original email (`original.eml`) and its attachments are saved together.
- **Case number first, address second:** the list of cases is a sheet anyone in the office can edit.
- **No guessing:** an unclear case or deadline is marked ⚠️ for a person.
- **Easy to correct:** choose or change the case and the date on the page. The files and the calendar follow.
- **Many addresses per client:** separate them with commas. A whole company works too: `@example.com`.
- **Filed once:** an email met again on a re-run, or after a run stopped halfway, is filed once. Only the owner's mailbox is read, so mail sent only to colleagues is not filed.
- **Logged, even when not saved:** newsletters and automatic mail from senders that match no case, and internal mail without a case number, get a row in the log but no copy in Drive. An out-of-office reply from a client is filed, but gives no date. Other mail a program wrote, such as a court notice, keeps its dates. Mail the search never finds gets no row at all (see [Limitations](#limitations)).
- **Alerts:** after three failed tries, a person gets an email. If the alert cannot be sent, the log and the page say so.
- **Japanese and English dates:** `令和9年1月20日`, `2027年1月20日`, `January 20, 2027` (see [Which dates count](#which-dates-count)).

## Files
| File | What it is |
|---|---|
| `src/Code.gs` | The archiver |
| `src/Web.gs`, `src/Page.html` | The web page, in English and Japanese |
| `src/TestData.gs` | Made-up cases and emails, and a menu that prepares a fresh test. For real use, delete it and put `-category:promotions -category:social` back in Settings > Gmail search: deleting the file does not change the setting |
| `src/appsscript.json` | Tokyo time, and the page: `executeAs: USER_ACCESSING`, `access: MYSELF` |
| `test/` | Runs the real code against in-memory copies of the Google services |

## Install
1. Turn on the Apps Script API: https://script.google.com/home/usersettings
2. `npm install`, `npx clasp login`, then `npx clasp create-script --type sheets --title "Case mail archiver" --rootDir src`
3. clasp replaces `src/appsscript.json` with its own. Put the original back, then `npm run push`. It runs the tests and uploads `src/`.
4. Open the Sheet, then **Archive > Set up**, and allow access.
5. Fill in **案件一覧 Cases** and check **設定 Settings**.
6. **Archive > Run every 5 minutes (my mailbox)**.

The person who runs **Set up** first becomes the owner. Only the owner's mailbox is ever read.

**More people:** share the Sheet (edit), the archive folder (edit) and the deadline calendar (make changes to events) with them, and add them to `ALLOWED_EMAILS` (see [Web page](#web-page)). Each of them then adds the calendar in Google Calendar, from the sharing email or with *Other calendars > +*. What they decide is saved at once, and a copy moves at once into a case folder that already exists. A new case folder is made, a copy moves into it and a dismissed copy goes to the trash at the owner's next check, because only the owner makes and trashes files in the archive.
Put the whole office domain in *Office addresses*, for example `@example.com`.

## Web page
Shows what needs checking, all mail, the next deadlines and the cases. A person can choose or change a case, create one, change a date, dismiss spam or retry a failed email there.
- `npm run preview` shows it on http://localhost:8791 with made-up data (`node test/preview.js 8800` for another port).
- **First deployment:** `npx clasp create-deployment`, then note the ID it prints. Later, `DEPLOYMENT_ID=<that ID> npm run deploy` tests, uploads and updates that deployment, so the address stays the same. Without `DEPLOYMENT_ID` it uploads the code, then stops with a message and updates no deployment.
- **The menu link:** set the script property `PAGE_URL` (Project Settings > Script properties) to the deployment's address ending in `/exec`. Without it, **Archive > Open the web page** uses the address Google gives the script, which may be the `/dev` one that only editors can open.
- Only the owner can open the page (`access: MYSELF`).
- **Listed people:** a second deployment can open for any Google account, but shows the page only to the owner and the addresses in the script property `ALLOWED_EMAILS` (separate with commas). Set `access` to `ANYONE` in `src/appsscript.json` only while you run `npm run push` and then `npx clasp create-deployment` (the first time) or `npx clasp update-deployment <second ID>` (later). Then put `MYSELF` back and push again. Never commit `ANYONE`. `npm run deploy` does not touch this deployment.
- The page runs as the person who opens it. So each listed person approves the Google permissions for their own account and needs the Sheet, the folder and the calendar shared with them. Their own mailbox is never read.

## Settings
| Setting | Meaning |
|---|---|
| Start | Mail before this is not touched. An older date also files old mail, over several runs |
| Gmail search | What to leave out, e.g. `-from:shop.com`. Everything else comes in. Mail left out here gets no log row |
| Office addresses | Never a client. Your own address always counts |
| Case number pattern | A regular expression, e.g. `H-\d{4}-\d{3}` for `H-2026-001`. Letters match in either case. A broken or empty pattern stops the run with one clear message, which the page also shows. The page suggests the next number only for numbers of this shape |
| Alert email | Who hears about mail that could not be filed. Empty means the owner |

## Which dates count
- A date counts only next to a word that explains it:
  - deadlines: 期限, 締切, 締め切り, 〆切, 期日, due, due date, deadline, by, no later than, and a date such as `2027年1月20日` or `2027/1/20` followed by まで, 迄 or 必着;
  - hearings and meetings: 口頭弁論, 弁論準備手続, 打合せ, 打ち合わせ, 会議, 面談, hearing, meeting, appointment, trial.
- A full date has a year: `2027年1月20日`, `2027/1/20`, `令和9年1月20日`, `January 20, 2027`, `20 January 2027`. Reiwa is the only era that is read; `令和元年` works.
- Exactly one such date in the email, from the email's own date on, makes a calendar event. A date without a year, two different dates, or a date that was changed or cancelled goes to a person.
- Office holidays and periods are left out: a line with まで or 迄 and a word for time off or a period (休業, 休暇, お休み, 不在, 期間), or a date followed by から, ~ or 〜. If such a line also has a date with a deadline or meeting word, by, までに or 必着, a person checks it.
- Quoted lines (`>`) and the older email below a reply are not read. Out-of-office replies give no date.
- Old mail filed late (Start set in the past): a date that has passed is written in the log but gets no event.
- A reply in the same Gmail thread and case that repeats the date joins the first email's event, so the calendar shows it once. When the first email leaves the event, it shows the next one.

## Try it with made-up data
**Test data > Prepare a fresh test** cleans up, sets up and sends 5 made-up emails. Then press **Check new mail** on the page: 3 are done and 2 need checking.
- It stops the automatic run, moves the test emails and the archive folder to the trash, **permanently deletes the deadline calendar** and rebuilds the sheets. Colleagues must then be given access to the new folder and calendar again.
- It asks first when anything looks real: a case or logged email whose address does not end in `.example`, an old log or case sheet with rows, or a folder in the archive that the test does not make. Mail in Gmail stays, except the test emails.
- **Send 5 more made-up emails** refuses while the Cases sheet holds real cases, because the test emails use the case numbers H-2026-001 to 003.
- `TEST_SEARCH` in `src/TestData.gs` also leaves out the Updates and Forums tabs and senders named noreply, no-reply, notifications or login. A real person's mail sorted there is never seen during a test. Deleting `TestData.gs` does not restore the search: put `-category:promotions -category:social` back in Settings > Gmail search.

## Tests
- `npm test` runs `node --test`. It needs Node 18 or newer, and no Google account or network.
- `test/world.js` holds small in-memory copies of Gmail, Drive, Sheets, Calendar, Properties, Lock and the other services. The real `.gs` files run against them in a `vm` context.
- `test/archiver.test.js` covers filing, deadlines, retries and the test menu. `test/web.test.js` covers the page functions, access, and that every message for people has a Japanese version.

## Limitations
- **One mailbox:** only the owner's. Mail sent only to colleagues is never seen.
- **What the search does not find gets no log row:** mail left out by the Gmail search setting, drafts, trash, mail before Start, and the archive's own alerts. Gmail search finds threads, and the script takes every message in them, so `-from:shop.com` does not keep out a shop email in a thread where someone else replied.
- **Tokyo time is enforced:** the script stops if the project's time zone is not Asia/Tokyo.
- **One case per email:** an email that names two case numbers goes to a person.
- **No OCR and no PDF text:** dates and case numbers come from the subject and the plain text of the email. Attachments are saved, not read.
- **Apps Script limits:** a run stops after 4.5 minutes (Google stops scripts at 6) and files up to 50 emails. Gmail, Drive and Calendar have daily quotas, so a large back-fill takes many runs.
- **Two people at once:** choosing a case or dismissing an email from a page opened before a colleague changed it is refused, and the page shows the newer state. A date has no such check: the last save wins.
- **Separate threads, separate events:** two emails in different threads with the same date make two events. The page lists each date once per case. A date a listed person types for an email that had none is not tied to its thread, because only the owner's run reads Gmail, so a reply repeating it gets its own event.

## Security model
- The manifest has no `oauthScopes` list, so Google asks for full access to Gmail, Drive, Calendar and Sheets.
- With `executeAs: USER_ACCESSING`, each person who uses the page grants those permissions for their own account. The code reads only the owner's mailbox: every function that reads mail or turns on the timer checks that the person is the owner, and the page functions check `ALLOWED_EMAILS` first.
- Every editor of the Sheet can open the script and change its code and Script Properties, such as `owner` and `ALLOWED_EMAILS`. People who use the page need edit access to the Sheet, so treat them as admins.
- Text from emails is written to the Sheet with a leading `'`, so it never becomes a formula, a number or a date.
- On the page, email text is always set as text, never as HTML, and links are only made to `drive.google.com` and `docs.google.com`.
- `npm audit` reports issues in the dependencies of `@google/clasp`, the upload tool. It runs only on the developer's computer and is not part of the script that runs in Google.
