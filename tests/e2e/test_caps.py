"""Checks the spending and abuse limits (contract D12) against throwaway local servers.

    python3 tests/e2e/test_caps.py

Starts `wrangler pages dev` on spare ports with tiny limits and a fresh local database each time.
Needs dist/ built and .dev.vars present (the AI key is only used by the one call that is allowed through).
"""
import subprocess, time, tempfile, sys, os, pathlib, requests, signal
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
results = []
def check(ok, what, detail=''):
    results.append((bool(ok), what))
    print(('PASS ' if ok else 'FAIL ') + what + (f'  [{detail}]' if detail and not ok else ''), flush=True)

def server(port, **binds):
    state = tempfile.mkdtemp()
    cmd = ['npx', 'wrangler', 'pages', 'dev', 'dist', '--port', str(port), '--d1', 'DB=holos-caps',
           '--persist-to', state, '--compatibility-date', '2026-11-01']
    for k, v in binds.items():
        cmd += ['--binding', f'{k}={v}']
    proc = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, preexec_fn=os.setsid)
    base = f'http://localhost:{port}'
    for _ in range(60):
        try:
            if requests.get(base + '/api/config', timeout=1).ok:
                return proc, base
        except Exception:
            pass
        time.sleep(0.5)
    raise RuntimeError('server did not start')

def stop(proc):
    os.killpg(proc.pid, signal.SIGTERM)
    proc.wait(timeout=10)

ITEM = {'item': {'text': 'Dentist on Friday at 3pm'}, 'tz': 'America/New_York', 'today': '2026-12-09'}

# 1. Per-visitor minute limit
proc, base = server(8791, AI_CLIENT_MINUTE_CALLS='2')
try:
    codes = []
    for i in range(3):
        r = requests.post(base + '/api/ai/interpret', json=ITEM, timeout=60)
        codes.append((r.status_code, r.json().get('error', {}).get('code'), r.headers.get('retry-after')))
    check(codes[0][0] == 200 and codes[1][0] == 200, 'calls under the minute limit go through', str(codes))
    check(codes[2][0] == 429 and codes[2][1] == 'rate_limited' and codes[2][2], 'third call in a minute is refused with Retry-After', str(codes[2]))
    # Vault creation is limited too
    vc = [requests.post(base + '/api/vault', json={'authHash': 'a' * 64}, timeout=10).status_code for _ in range(7)]
    check(vc[:5] == [200] * 5 and 429 in vc[5:], 'vault creation is rate limited', str(vc))
finally:
    stop(proc)

# 2. Per-visitor daily limit
proc, base = server(8792, AI_CLIENT_DAILY_CALLS='1', AI_CLIENT_MINUTE_CALLS='30')
try:
    r1 = requests.post(base + '/api/ai/interpret', json=ITEM, timeout=60)
    r2 = requests.post(base + '/api/ai/interpret', json=ITEM, timeout=60)
    check(r1.status_code == 200 and r2.status_code == 429 and r2.json()['error']['code'] == 'daily_limit', 'daily per-visitor limit', f'{r1.status_code} {r2.text[:120]}')
finally:
    stop(proc)

# 3. Whole-site daily budget, and what the app shows when it is spent
proc, base = server(8793, AI_DAILY_BUDGET_USD='0.0000001')
try:
    r = requests.post(base + '/api/ai/interpret', json=ITEM, timeout=60)
    check(r.status_code == 429 and r.json()['error']['code'] == 'daily_budget', 'site daily budget refuses calls once spent', r.text[:200])
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
        pg = b.new_page()
        pg.goto(base + '/#/now')
        pg.fill('form.capture textarea', 'Dentist on Friday at 3pm')
        pg.click('form.capture button[type=submit]')
        pg.wait_for_selector('.deck .error', timeout=20000)
        msg = pg.inner_text('.deck')
        check('Write the card' in msg and 'Keep as a note' in msg, 'app offers to write the card by hand when AI is unavailable', msg[:200])
        pg.click('.deck button:has-text("Write the card")')
        pg.locator('dialog.sheet').get_by_label('Date', exact=True).fill('2026-12-11')
        pg.click('dialog.sheet button[type=submit]')
        pg.wait_for_timeout(400)
        n = pg.evaluate("""() => new Promise((res) => { const q = indexedDB.open('holos'); q.onsuccess = () => {
            const g = q.result.transaction('entries').objectStore('entries').getAll(); g.onsuccess = () => res(g.result.length); }; })""")
        check(n == 1, 'hand-written card is kept')
        b.close()
finally:
    stop(proc)

# 4. With AI switched off on the site (no key), the app still works by hand
proc, base = server(8794, LUMINAL_API_KEY='')
try:
    cfg = requests.get(base + '/api/config', timeout=5).json()
    check(cfg['ai'] is False, 'no AI key means AI reading is reported off', str(cfg))
    r = requests.post(base + '/api/ai/interpret', json=ITEM, timeout=10)
    check(r.status_code == 503, 'AI routes answer 503 without a key', str(r.status_code))
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
        pg = b.new_page()
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(base + '/#/now')
        pg.wait_for_selector('form.capture')
        check('write each card yourself' in pg.inner_text('form.capture'), 'capture box says AI reading is off')
        pg.fill('form.capture textarea', 'Dentist on Friday at 3pm')
        pg.click('form.capture button[type=submit]')
        pg.wait_for_selector('.deck button:has-text("Write the card")', timeout=10000)
        pg.click('.deck button:has-text("Write the card")')
        d = pg.locator('dialog.sheet')
        d.locator('[role=radiogroup][aria-label=Category] label', has_text='Plans and events').click()
        d.get_by_label('Date', exact=True).fill('2026-12-11')
        d.get_by_label('Time').fill('15:00')
        pg.click('dialog.sheet button[type=submit]')
        pg.wait_for_timeout(300)
        pg.goto(base + '/#/now')
        pg.wait_for_selector('.context-list .row')
        check('Dentist' in pg.inner_text('.context-list'), 'hand-written card shows on the home screen without AI', pg.inner_text('.context-list')[:200])
        pg.goto(base + '/#/settings')
        check(pg.locator('label.switch-row', has_text='Read what I add with AI').locator('input').is_disabled(), 'AI switch is off and disabled without a key')
        check(not errs, 'no page errors without AI', '; '.join(errs[:2]))
        b.close()
finally:
    stop(proc)

failed = [r for r in results if not r[0]]
print(f'\n{len(results) - len(failed)}/{len(results)} passed (caps)')
sys.exit(1 if failed else 0)
