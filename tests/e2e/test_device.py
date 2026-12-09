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
    pg.wait_for_function("""(src) => { const s = document.querySelector('.stack'); const rx = new RegExp(src, 'i');
        return s && rx.test(s.innerText) && !s.querySelector('.reading'); }""", arg=pattern, timeout=timeout)
  except Exception:
    print('STACK WAS:', pg.inner_text('.stack')[:500])
    raise
  return pg.inner_text('.stack')

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    ctx = browser.new_context(viewport={'width': 412, 'height': 915}, device_scale_factor=2, timezone_id='America/New_York',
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
    pg.goto(BASE + '/#/cards'); pg.goto(BASE + '/#/now')
    text = stack_ready(pg, 'demo night|robotics')
    check(re.search('from your share sheet', text), 'shared screenshot lands on Now, marked as shared', text[:200])
    check(re.search(r'Dec 17|Thu', text), 'shared screenshot is read with its date', text[:300])
    pg.locator('.stack .card-actions button').first.click()
    pg.wait_for_timeout(400)
    shared_left = pg.evaluate("""() => new Promise((res) => { const q = indexedDB.open('cardlet'); q.onsuccess = () => {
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
    pg.locator('.stack .card-actions button').first.click()
    pg.wait_for_timeout(400)

    # Offline: the app opens from the cache, and new items wait for the network
    ctx.set_offline(True)
    pg.reload()
    pg.wait_for_selector('form.capture', timeout=15000)
    check(True, 'app opens offline')
    pg.fill('form.capture textarea', 'Call grandma on Sunday afternoon')
    pg.click('form.capture button[type=submit]')
    pg.wait_for_function("() => /offline/i.test(document.querySelector('.stack')?.innerText || '')", timeout=15000)
    check(True, 'item added offline waits with a clear message')
    ctx.set_offline(False)
    pg.evaluate("() => window.dispatchEvent(new Event('online'))")
    text = stack_ready(pg, 'grandma')
    check(re.search('Sun', text), 'waiting item is read once back online', text[:200])
    pg.locator('.stack .card-actions button').first.click()

    # Phone layout: the tab bar sits at the bottom of the screen
    box = pg.locator('nav.tabs').bounding_box()
    check(box and box['y'] + box['height'] >= 900, 'phone tab bar sits at the bottom', str(box))
    pg.screenshot(path=str(HERE / 'out' / 'android-now.png'))
    check(not errors, 'no page errors', '; '.join(errors[:3]))
    browser.close()

failed = [r for r in results if not r[0]]
print(f'\n{len(results) - len(failed)}/{len(results)} passed (device)')
sys.exit(1 if failed else 0)
