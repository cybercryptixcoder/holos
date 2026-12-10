"""End-to-end test of the app on this device, with live AI reading.

Run against a local `npm run dev` server (or any deployment):
    python3 tests/e2e/test_app.py [base_url] [--phone]
Needs Playwright for Python and Chrome. Uses the fixtures in tests/e2e/fixtures.
"""
import sys, json, pathlib, zipfile, datetime, time, re, tempfile
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).parent
FIX = HERE / 'fixtures'
OUT = HERE / 'out'
OUT.mkdir(exist_ok=True)
args = [a for a in sys.argv[1:] if not a.startswith('--')]
BASE = args[0] if args else 'http://localhost:8788'
PHONE = '--phone' in sys.argv
TAG = 'phone' if PHONE else 'desktop'

results = []
def check(ok, what, detail=''):
    results.append((bool(ok), what, detail))
    print(('PASS ' if ok else 'FAIL ') + what + (f'  [{detail}]' if detail and not ok else ''), flush=True)
    return ok

ENTRIES_JS = """() => new Promise((res, rej) => { const q = indexedDB.open('holos'); q.onerror = () => rej(q.error);
  q.onsuccess = () => { const g = q.result.transaction('entries').objectStore('entries').getAll(); g.onsuccess = () => { q.result.close(); res(g.result.filter(e => !e.deleted)); }; }; })"""

def entries(pg):
    return pg.evaluate(ENTRIES_JS)

def find(pg, pattern):
    rx = re.compile(pattern, re.I)
    return [e for e in entries(pg) if rx.search(e['statement'])]

def wait_ready(pg, timeout=120000):
    pg.wait_for_function("""() => { const c = document.querySelector('.deck .index-card');
        return c && !c.querySelector('.reading'); }""", timeout=timeout)
    pg.wait_for_timeout(250)
    return pg.inner_text('.deck')

def first_choice(pg):
    pg.locator('.deck .card-actions button').first.click()
    pg.wait_for_timeout(600)

def capture_text(pg, text):
    pg.goto(BASE + '/#/now')
    pg.wait_for_selector('form.capture textarea')
    pg.fill('form.capture textarea', text)
    pg.click('form.capture button[type=submit]')
    return wait_ready(pg)

def a11y_problems(pg):
    return pg.evaluate("""() => {
      const out = [];
      for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea')) {
        if (el.closest('[hidden]') || el.offsetParent === null && el.type !== 'file') continue;
        let name = (el.getAttribute('aria-label') || '').trim();
        if (!name && el.labels && el.labels.length) name = [...el.labels].map(l => l.innerText).join(' ').trim();
        if (!name && el.id) { const l = document.querySelector(`label[for="${el.id}"]`); if (l) name = l.innerText.trim(); }
        if (!name) name = (el.innerText || el.value || el.placeholder || el.title || '').trim();
        if (!name) out.push(el.outerHTML.slice(0, 120));
      }
      return out; }""")

today = datetime.date.today()
def next_weekday(wd):  # 0 = Monday
    d = today + datetime.timedelta(days=1)
    while d.weekday() != wd:
        d += datetime.timedelta(days=1)
    return d

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    vp = {'width': 390, 'height': 844} if PHONE else {'width': 1280, 'height': 860}
    ctx = browser.new_context(viewport=vp, device_scale_factor=2 if PHONE else 1, accept_downloads=True, timezone_id='America/New_York')
    pg = ctx.new_page()
    problems = []
    pg.on('console', lambda m: problems.append(f'{m.type}: {m.text}') if m.type == 'error' else None)
    pg.on('pageerror', lambda e: problems.append(f'pageerror: {e}'))
    pg.on('dialog', lambda d: d.accept())

    pg.goto(BASE + '/')
    pg.wait_for_selector('form.capture')
    check(pg.locator('.empty-state').count() == 1, 'first visit shows the empty state')
    check(pg.locator('nav.tabs').count() == 0 and pg.locator('.menu-btn').count() == 1, 'one screen: no tab bar, a menu button')
    # Tapping the text box gives no focus ring; keyboard focus still shows one.
    pg.click('form.capture textarea')
    check(pg.evaluate("getComputedStyle(document.querySelector('form.capture textarea')).outlineStyle") == 'none', 'no focus ring on tap')
    pg.keyboard.press('Shift+Tab')
    ring = pg.evaluate("document.documentElement.classList.contains('kb') && getComputedStyle(document.activeElement).outlineStyle")
    check(ring == 'solid', 'keyboard focus shows a ring', str(ring))
    pg.mouse.click(5, 300)
    sel = pg.evaluate("getComputedStyle(document.body).userSelect || getComputedStyle(document.body).webkitUserSelect")
    check(sel == 'none', 'app text is not selectable like a web page', sel)

    # 1. A typed plan becomes a dated, planned card
    sat = next_weekday(5)
    text = capture_text(pg, "Priya's birthday dinner this Saturday at 7pm, Olive Garden on College Ave. I said I'd come.")
    check('Priya' in text, 'typed plan is read into a card', text[:200])
    first_choice(pg)
    pri = [e for e in find(pg, 'Priya') if e.get('date')]
    check(len(pri) == 1 and pri[0].get('date') == sat.isoformat() and pri[0].get('time') == '19:00', 'plan saved with the right date and time', json.dumps(pri)[:300])
    check(pri and pri[0].get('state') == 'planned', 'choosing "Going" marks it planned', pri and pri[0].get('state'))
    check('Priya' in pg.inner_text('.context-list .group[data-cat=plans]'), 'plan shows under Plans and events on the home screen')
    check(pg.locator('.empty-state').count() == 0, 'empty state goes away once there is a card')

    # 2. A screenshot (image) is read
    pg.goto(BASE + '/#/now')
    pg.set_input_files('form.capture input[type=file] >> nth=0', str(FIX / 'invite.png'))
    pg.wait_for_selector('.thumb img')
    pg.click('form.capture button[type=submit]')
    text = wait_ready(pg)
    check(re.search(r'\d', text) and 'screenshot' in text.lower(), 'screenshot is read into a card', text[:300])
    before = len(entries(pg))
    first_choice(pg)
    check(len(entries(pg)) > before, 'screenshot card kept')

    # 3. A change to an existing plan updates it instead of duplicating it
    sun = sat + datetime.timedelta(days=1)
    text = capture_text(pg, "Priya's dinner got moved to Sunday at 8pm")
    check('Updates:' in text, 'change is shown as an update of the existing card', text[:300])
    first_choice(pg)
    pri = [e for e in find(pg, 'Priya') if e.get('date')]
    check(len(pri) == 1, 'no duplicate card after the update', str(len(pri)))
    check(pri and pri[0].get('date') == sun.isoformat() and pri[0].get('time') == '20:00', 'updated date and time', json.dumps(pri)[:300])
    check(pri and len(pri[0].get('versions') or []) >= 1, 'old version is kept')

    # 4. An interest becomes a signal under Lately into
    text = capture_text(pg, "I've been watching a ton of bouldering videos lately and really want to try it")
    first_choice(pg)
    sig = [e for e in entries(pg) if e['type'] == 'signal']
    check(len(sig) >= 1, 'interest saved as a signal', text[:200])
    check(re.search('boulder', pg.inner_text('.context-list .group[data-cat=interests]'), re.I), 'signal shows under Interests')

    # 5. A link is read (unfurled where the site allows it)
    text = capture_text(pg, 'https://en.wikipedia.org/wiki/Bouldering')
    check(len(text) > 20, 'link is read', text[:200])
    pg.locator('.deck .card-actions button').first.click()
    pg.wait_for_timeout(500)

    # 6. A due planned card gets a check-in, and "Done" files it to history
    pg.goto(BASE + '/#/now')
    pg.click('.menu-btn')
    pg.wait_for_selector('h1:has-text("Settings")')
    pg.click('button:has-text("Write a card yourself")')
    pg.wait_for_selector('dialog.sheet[open]')
    pg.locator('dialog.sheet').get_by_label('What should AIs know?').fill('Submit CMPSC 465 homework 7')
    pg.locator('dialog.sheet [role=radiogroup][aria-label=Category] label', has_text='Work and school').click()
    pg.locator('dialog.sheet').get_by_label('Date', exact=True).fill((today - datetime.timedelta(days=1)).isoformat())
    check(pg.locator('dialog.sheet .sheet-more').get_attribute('open') is None, 'rare fields are folded under More')
    pg.click('dialog.sheet .sheet-more summary')
    pg.locator('dialog.sheet [role=radiogroup][aria-label=State] label', has_text='Planned').click()
    pg.click('dialog.sheet button[type=submit]')
    pg.wait_for_timeout(400)
    check(len(find(pg, 'homework 7')) == 1, 'card written by hand is saved')
    pg.goto(BASE + '/#/now')
    pg.reload()
    pg.wait_for_selector('.deck .index-card', timeout=10000)
    text = pg.inner_text('.deck')
    check('Did it happen' in text and 'homework 7' in text, 'past-due plan asks a check-in', text[:200])
    pg.click('.deck button:has-text("Done")')
    pg.wait_for_timeout(400)
    hw = find(pg, 'homework 7')
    check(hw and hw[0]['state'] == 'done' and hw[0]['status'] == 'history', 'check-in answer files it as done', json.dumps(hw)[:200])

    # 6b. A plan coming up in a few days, written down a while ago, asks "Still going?"
    soon = (today + datetime.timedelta(days=3)).isoformat()
    old = (datetime.datetime.now(datetime.UTC) - datetime.timedelta(days=9)).isoformat()[:19] + 'Z'
    for sid, st in [('pretest1', 'Jazz night at the State Theatre'), ('pretest2', 'Pottery class with Mira')]:
        pg.evaluate("""(e) => new Promise((res) => { const q = indexedDB.open('holos'); q.onsuccess = () => {
          const tx = q.result.transaction('entries', 'readwrite'); tx.objectStore('entries').put(e); tx.oncomplete = () => { q.result.close(); res(); }; }; })""",
          {'id': sid, 'type': 'fact', 'category': 'plans', 'statement': st, 'detail': '', 'date': soon, 'time': '19:00', 'endDate': None, 'repeat': None,
           'state': None, 'tags': [], 'private': False, 'status': 'current', 'count': 1, 'lastSeen': old[:10], 'sourceIds': [], 'createdAt': old, 'updatedAt': old, 'versions': [], 'origin': 'manual'})
    pg.reload()
    pg.wait_for_function("() => /Still going/.test(document.querySelector('.deck')?.innerText || '')", timeout=10000)
    for _ in range(2):
        text = pg.inner_text('.deck')
        if 'Jazz' in text:
            pg.click('.deck button:has-text("Still going")')
        else:
            pg.click('.deck button:has-text("Not anymore")')
        pg.wait_for_timeout(500)
    jazz = [e for e in entries(pg) if e['id'] == 'pretest1'][0]
    pot = [e for e in entries(pg) if e['id'] == 'pretest2'][0]
    check(jazz['state'] == 'planned' and jazz.get('preAsked') and jazz['status'] == 'current', '"Still going" keeps the plan and asks no more', json.dumps(jazz)[:200])
    check(pot['status'] == 'archived', '"Not anymore" takes the plan out of your context', pot['status'])
    pg.reload()
    pg.wait_for_timeout(800)
    check('Jazz' not in pg.inner_text('.deck') and 'Pottery' not in pg.inner_text('.deck'), 'answered check-ins are not asked again')
    check('Pottery' not in pg.inner_text('.context-list'), 'a plan you dropped leaves the list')

    # 7. Edit a card: rename, make private, see versions
    pg.goto(BASE + '/#/now')
    pg.locator('.context-list .row', has_text=re.compile('boulder', re.I)).first.click()
    pg.wait_for_selector('dialog.sheet[open]')
    pg.locator('dialog.sheet').get_by_label('What should AIs know?').fill('Getting into bouldering')
    pg.locator('dialog.sheet input.switch').check()
    pg.click('dialog.sheet button[type=submit]')
    pg.wait_for_timeout(400)
    b = find(pg, 'Getting into bouldering')
    check(b and b[0]['private'] and len(b[0].get('versions') or []) >= 1, 'edit saved, marked private, version recorded', json.dumps(b)[:300])
    check(pg.locator('.context-list .row', has_text='Getting into bouldering').locator('svg[aria-label=Private]').count() == 1, 'private card shows a lock')
    pg.fill('.context input[type=search]', 'priya')
    pg.wait_for_timeout(200)
    check('Priya' in pg.inner_text('.context-list') and 'bouldering' not in pg.inner_text('.context-list'), 'search filters the list')
    pg.fill('.context input[type=search]', '')

    # 8. Copy all my cards: plain text for any AI, private cards left out
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
    pg.click('.menu-btn')
    pg.click('button:has-text("Copy all my cards")')
    pg.wait_for_timeout(400)
    copied = pg.evaluate('navigator.clipboard.readText()')
    check('Priya' in copied and 'Getting into bouldering' not in copied, 'copy-all has the cards without the private one', copied[:200])
    pg.click('.back-btn')
    pg.wait_for_selector('form.capture')
    check(pg.url.endswith('#/now'), 'Back returns to the home screen', pg.url)

    # 9. Onboarding: paste from an AI's memory
    pg.goto(BASE + '/#/import')
    pg.click('button:has-text("Memory from an AI you use")')
    pg.get_by_label('What the assistant answered').fill((FIX / 'memory_paste.txt').read_text())
    n0 = len(entries(pg))
    pg.click('button:has-text("Read it")')
    pg.wait_for_selector('h1:has-text("Review your cards")', timeout=240000)
    cands = pg.locator('li.cand').count()
    check(cands >= 8, 'memory paste gives cards to review', str(cands))
    shot = OUT / f'{TAG}-review.png'
    pg.screenshot(path=str(shot), full_page=True)
    pg.click('button:has-text("Keep selected")')
    pg.wait_for_selector('h1:has-text("kept")', timeout=20000)
    n1 = len(entries(pg))
    check(n1 > n0 + 5, 'kept cards are saved', f'{n0} -> {n1}')
    check(pg.locator('a:has-text("Done")').count() == 1, 'onboarding ends with a way back home')

    # 10. Onboarding: a WhatsApp chat-with-yourself export (zip)
    tmp = pathlib.Path(tempfile.mkdtemp())
    z = tmp / 'WhatsApp Chat - Notes.zip'
    with zipfile.ZipFile(z, 'w', zipfile.ZIP_DEFLATED) as zf:
        zf.writestr('WhatsApp Chat with Notes.txt', (FIX / 'selfchat.txt').read_text())
    pg.goto(BASE + '/#/now')
    pg.goto(BASE + '/#/import')
    pg.click('button:has-text("Your notes-to-self")')
    pg.set_input_files('input[type=file]', str(z))
    pg.wait_for_selector('button:has-text("Read them")', timeout=20000)
    check('messages' in pg.inner_text('.sources'), 'WhatsApp export is recognised', pg.inner_text('.sources')[:200])
    pg.click('button:has-text("Read them")')
    pg.wait_for_selector('h1:has-text("Review your cards")', timeout=300000)
    cands = pg.locator('li.cand').count()
    check(cands >= 5, 'chat export gives cards to review', str(cands))
    pg.click('button:has-text("Keep selected")')
    pg.wait_for_selector('h1:has-text("kept")', timeout=20000)
    n2 = len(entries(pg))
    check(n2 > n1, 'chat export cards saved', f'{n1} -> {n2}')
    dupes = {}
    for e in entries(pg):
        dupes.setdefault(e['statement'].lower(), 0)
        dupes[e['statement'].lower()] += 1
    check(max(dupes.values()) == 1, 'no exact duplicate cards after two imports', str([k for k, v in dupes.items() if v > 1][:5]))

    # 11. Backup, delete everything, restore
    pg.goto(BASE + '/#/settings')
    with pg.expect_download() as dl:
        pg.click('button:has-text("Download a backup")')
    backup = tmp / 'backup.json'
    dl.value.save_as(backup)
    data = json.loads(backup.read_text())
    check(len(data.get('entries', [])) == n2, 'backup holds every card', str(len(data.get('entries', []))))
    pg.click('button:has-text("Delete everything")')
    pg.wait_for_timeout(800)
    check(len(entries(pg)) == 0, 'delete everything empties this device')
    pg.goto(BASE + '/#/settings')
    pg.set_input_files('input[type=file]', str(backup))
    pg.wait_for_timeout(1500)
    check(len(entries(pg)) == n2, 'backup restores every card', str(len(entries(pg))))
    pri = [e for e in find(pg, 'Priya') if e.get('date')]
    check(pri and pri[0].get('date') == sun.isoformat(), 'restored card keeps its data')
    imgs = pg.evaluate("""() => new Promise((res) => { const q = indexedDB.open('holos'); q.onsuccess = () => {
      const g = q.result.transaction('captures').objectStore('captures').getAll();
      g.onsuccess = () => { q.result.close(); res(g.result.filter(c => c.image instanceof Blob && c.image.size > 1000).length); }; }; })""")
    check(imgs >= 1, 'restored items keep their screenshots', str(imgs))

    # 12. Accessible names and console
    for r in ['now', 'connect', 'import', 'settings']:
        pg.goto(f'{BASE}/#/{r}')
        pg.wait_for_timeout(500)
        pg.screenshot(path=str(OUT / f'{TAG}-full-{r}.png'), full_page=True)
        bad = a11y_problems(pg)
        check(not bad, f'every control on {r} has a name', '; '.join(bad[:3]))
    check(not problems, 'no console errors', '; '.join(problems[:5]))
    ctx.close()
    browser.close()

failed = [r for r in results if not r[0]]
print(f'\n{len(results) - len(failed)}/{len(results)} passed ({TAG})')
sys.exit(1 if failed else 0)
