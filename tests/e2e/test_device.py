"""End-to-end test of the installed-app paths: Android share sheet (Web Share Target),
the bookmarklet, the offline shell and offline queue, and the install manifest.

    python3 tests/e2e/test_device.py [base_url]
"""
import sys, json, base64, pathlib, re, urllib.parse
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).parent
FIX = HERE / 'fixtures'
args = [a for a in sys.argv[1:] if not a.startswith('--')]
BASE = args[0] if args else 'http://localhost:8788'

results = []
def check(ok, what, detail=''):
    results.append((bool(ok), what))
    print(('PASS ' if ok else 'FAIL ') + what + (f'  [{detail}]' if detail and not ok else ''), flush=True)

def stack_ready(pg, pattern, timeout=120000):
  try:
    pg.wait_for_function("""(src) => { const s = document.querySelector('.deck'); const rx = new RegExp(src, 'i');
        return s && rx.test(s.innerText) && !s.querySelector('.reading'); }""", arg=pattern, timeout=timeout)
  except Exception:
    print('STACK WAS:', pg.inner_text('.deck')[:500])
    raise
  return pg.inner_text('.deck')

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    # A time zone where it is daytime, so check-in notifications are not held for quiet hours.
    ctx = browser.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, timezone_id='Asia/Kolkata', has_touch=True, is_mobile=True,
                              user_agent='Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36')
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('dialog', lambda d: d.accept())

    # Install manifest and icons
    pg.goto(BASE + '/')
    pg.wait_for_selector('form.capture')
    man = pg.evaluate("() => fetch('/manifest.webmanifest').then(r => r.json())")
    st = man.get('share_target', {})
    check(st.get('action') == '/share-target' and st.get('method') == 'POST' and st.get('params', {}).get('files'), 'manifest declares a share target for files, text and links')
    for icon in man['icons']:
        code = pg.evaluate("(u) => fetch(u).then(r => r.status)", icon['src'])
        check(code == 200, f"icon {icon['src']} loads", str(code))

    # Service worker takes control
    pg.evaluate("() => navigator.serviceWorker.ready")
    pg.reload()
    pg.wait_for_selector('form.capture')
    check(pg.evaluate("() => !!navigator.serviceWorker.controller"), 'service worker controls the page')

    # Android share sheet: a screenshot plus text arrives as a POST to /share-target
    png = base64.b64encode((FIX / 'invite.png').read_bytes()).decode()
    pg.evaluate("""async (b64) => {
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const fd = new FormData();
        fd.append('title', 'Robotics club');
        fd.append('text', 'from Aanya');
        fd.append('files', new File([bytes], 'invite.png', { type: 'image/png' }));
        await fetch('/share-target', { method: 'POST', body: fd });
    }""", png)
    pg.goto(BASE + '/#/settings'); pg.goto(BASE + '/#/now')
    text = stack_ready(pg, 'demo night|robotics')
    check(re.search('from your share sheet', text), 'shared screenshot lands on the home screen, marked as shared', text[:200])
    check(re.search(r'Dec 17|Thu', text), 'shared screenshot is read with its date', text[:300])
    pg.locator('.deck .card-actions button').first.click()
    pg.wait_for_timeout(400)
    shared_left = pg.evaluate("""() => new Promise((res) => { const q = indexedDB.open('holos'); q.onsuccess = () => {
        const g = q.result.transaction('shared').objectStore('shared').getAll(); g.onsuccess = () => { q.result.close(); res(g.result.length); }; }; })""")
    check(shared_left == 0, 'share inbox is emptied after pickup', str(shared_left))

    # The share target also works before the service worker is installed (server fallback)
    code = pg.evaluate("() => fetch('/share-target', { method: 'POST', body: new FormData(), redirect: 'manual' }).then(r => r.type)")
    check(code in ('opaqueredirect', 'basic'), 'share target always answers with a redirect', code)

    # Bookmarklet
    payload = urllib.parse.quote(json.dumps({'url': 'https://en.wikipedia.org/wiki/Bouldering', 'title': 'Bouldering - Wikipedia', 'text': 'want to try this in January'}))
    pg.goto(BASE + '/#add=' + payload)
    pg.wait_for_selector('.toast', timeout=10000)
    check('Added from the page you were on' in pg.inner_text('.toasts'), 'bookmarklet adds the page')
    check(pg.url.endswith('#/now'), 'bookmarklet payload is removed from the address bar', pg.url)
    text = stack_ready(pg, 'boulder')
    check(re.search('from the bookmark', text), 'bookmarked page is read', text[:200])
    pg.locator('.deck .card-actions button').first.click()
    pg.wait_for_timeout(400)

    # Offline: the app opens from the cache, and new items wait for the network
    ctx.set_offline(True)
    pg.reload()
    pg.wait_for_selector('form.capture', timeout=15000)
    check(True, 'app opens offline')
    pg.fill('form.capture textarea', 'Call grandma on Sunday afternoon')
    pg.click('form.capture button[type=submit]')
    pg.wait_for_function("() => /offline/i.test(document.querySelector('.deck')?.innerText || '')", timeout=15000)
    check(True, 'item added offline waits with a clear message')
    ctx.set_offline(False)
    pg.evaluate("() => window.dispatchEvent(new Event('online'))")
    text = stack_ready(pg, 'grandma')
    check(re.search('Sun', text), 'waiting item is read once back online', text[:200])
    pg.locator('.deck .card-actions button').first.click()

    # Phone layout: one screen, composer at the bottom, photos and camera rather than a file browser
    pg.wait_for_timeout(500)
    box = pg.locator('.composer-dock').bounding_box()
    check(box and box['y'] + box['height'] >= 900 and pg.locator('nav.tabs').count() == 0, 'composer sits at the bottom, no tab bar', str(box))
    accepts = pg.eval_on_selector_all('form.capture input[type=file]', 'els => els.map(e => e.accept + "|" + (e.getAttribute("capture") || ""))')
    check(accepts == ['image/*|', 'image/*|environment'], 'phone picks photos or the camera, never a file browser', str(accepts))
    check(pg.get_attribute('form.capture .send', 'aria-label') == 'Take a photo', 'empty composer offers the camera')
    pg.fill('form.capture textarea', 'x')
    check(pg.get_attribute('form.capture .send', 'aria-label') == 'Add', 'typing turns it into Add')
    pg.fill('form.capture textarea', '')

    # Notifications: turn on, get a "Still going?" for a plan this week, answer it from the notification queue
    ctx.grant_permissions(['notifications'], origin=BASE)
    pg.goto(BASE + '/#/settings')
    pg.locator('label.switch-row', has_text='Notifications').locator('input.switch').check()
    pg.wait_for_timeout(1200)
    on = pg.evaluate("""() => new Promise((res) => { const q = indexedDB.open('holos'); q.onsuccess = () => {
        const g = q.result.transaction('meta').objectStore('meta').get('settings'); g.onsuccess = () => { q.result.close(); res(g.result && g.result.v.notifyOn); }; }; })""")
    check(on is True, 'notifications switch turns on', str(on))
    titles = pg.evaluate("() => navigator.serviceWorker.ready.then(r => r.getNotifications()).then(n => n.map(x => x.title))")
    check('Notifications are on' in titles, 'turning on shows a confirming notification', str(titles))
    import datetime
    soon = (datetime.date.today() + datetime.timedelta(days=3)).isoformat()
    old = (datetime.datetime.now(datetime.UTC) - datetime.timedelta(days=8)).isoformat()[:19] + 'Z'
    pg.evaluate("""(e) => new Promise((res) => { const q = indexedDB.open('holos'); q.onsuccess = () => {
        const tx = q.result.transaction('entries', 'readwrite'); tx.objectStore('entries').put(e); tx.oncomplete = () => { q.result.close(); res(); }; }; })""",
        {'id': 'notif1', 'type': 'fact', 'category': 'plans', 'statement': 'Comedy show at the Bryce Jordan Center', 'detail': '', 'date': soon, 'time': '20:00', 'endDate': None, 'repeat': None,
         'state': 'planned', 'tags': [], 'private': False, 'status': 'current', 'count': 1, 'lastSeen': old[:10], 'sourceIds': [], 'createdAt': old, 'updatedAt': old, 'versions': [], 'origin': 'manual'})
    pg.reload(); pg.wait_for_selector('h1:has-text("Settings")')
    pg.evaluate("() => navigator.serviceWorker.ready.then(r => r.getNotifications()).then(n => n.forEach(x => x.close()))")
    pg.evaluate("() => navigator.serviceWorker.controller.postMessage({ type: 'announce', hour: 14 })")
    pg.wait_for_timeout(1500)
    notes = pg.evaluate("() => navigator.serviceWorker.ready.then(r => r.getNotifications()).then(n => n.map(x => ({ title: x.title, body: x.body, actions: (x.actions || []).map(a => a.action), card: x.data && x.data.cardId })))")
    still = [n for n in notes if n['title'] == 'Still going?']
    check(still and 'Comedy show' in still[0]['body'] and still[0]['actions'] == ['going', 'not'], 'the service worker asks "Still going?" with answer buttons', json.dumps(notes)[:300])
    # Tapping "Not anymore" queues the answer and opens Holos, which applies it.
    if still:
        pg.evaluate("""(id) => new Promise((res) => { const q = indexedDB.open('holos'); q.onsuccess = () => {
            const tx = q.result.transaction('meta', 'readwrite'); tx.objectStore('meta').put({ k: 'answers', v: [{ cardId: id, answer: 'not', at: Date.now() }] }); tx.oncomplete = () => { q.result.close(); res(); }; }; })""", still[0]['card'])
        pg.goto(BASE + '/#/now'); pg.reload()
        for _ in range(20):
            pg.wait_for_timeout(500)
            if pg.evaluate("() => !!document.querySelector('.toast')"): break
        dbg = pg.evaluate("""() => new Promise((res) => { const q = indexedDB.open('holos'); q.onsuccess = () => {
            const t = q.result.transaction(['meta', 'cards']); const a = t.objectStore('meta').get('answers'); const c = t.objectStore('cards').getAll();
            t.oncomplete = () => { q.result.close(); res({ answers: a.result, cards: c.result.map(x => [x.id, x.kind, x.checkin, x.entryId]) }); }; }; })""")
        if dbg['cards']: print('debug', still[0]['card'], dbg)
        st = pg.evaluate("""() => new Promise((res) => { const q = indexedDB.open('holos'); q.onsuccess = () => {
            const g = q.result.transaction('entries').objectStore('entries').get('notif1'); g.onsuccess = () => { q.result.close(); res(g.result.status); }; }; })""")
        check(st == 'archived', 'an answer from a notification updates the card', st)
        pg.evaluate("() => navigator.serviceWorker.controller.postMessage({ type: 'announce', hour: 14 })")
        pg.wait_for_timeout(1000)
        again = pg.evaluate("() => navigator.serviceWorker.ready.then(r => r.getNotifications()).then(n => n.filter(x => x.title === 'Still going?' && /Comedy/.test(x.body)).length)")
        check(again <= 1, 'it is not asked twice', str(again))
    pg.evaluate("() => navigator.serviceWorker.controller.postMessage({ type: 'announce', hour: 23 })")
    pg.goto(BASE + '/#/now')
    pg.screenshot(path=str(HERE / 'out' / 'android-now.png'))
    check(not errors, 'no page errors', '; '.join(errors[:3]))
    browser.close()

failed = [r for r in results if not r[0]]
print(f'\n{len(results) - len(failed)}/{len(results)} passed (device)')
sys.exit(1 if failed else 0)
