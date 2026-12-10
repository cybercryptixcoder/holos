"""End-to-end test of sync, pairing, live AI connections (MCP) and the capture link.

    python3 tests/e2e/test_sync.py [base_url] [--d1 path/to/local.sqlite]

Uses two browser profiles (two devices), the official MCP Python SDK in both protocol eras,
and plain HTTP for the capture link. Needs the server to have SYNC_ENABLED=1.
"""
import sys, json, re, time, asyncio, pathlib, sqlite3, concurrent.futures, datetime
import requests
from playwright.sync_api import sync_playwright
from mcp import Client

HERE = pathlib.Path(__file__).parent
FIX = HERE / 'fixtures'
args = [a for a in sys.argv[1:] if not a.startswith('--')]
BASE = args[0] if args else 'http://localhost:8788'
D1 = sys.argv[sys.argv.index('--d1') + 1] if '--d1' in sys.argv else None

results = []
def check(ok, what, detail=''):
    results.append((bool(ok), what))
    print(('PASS ' if ok else 'FAIL ') + what + (f'  [{detail}]' if detail and not ok else ''), flush=True)
    return ok

pool = concurrent.futures.ThreadPoolExecutor(1)
def run(coro):
    return pool.submit(asyncio.run, coro).result()

def text_of(result):
    return '\n'.join(getattr(c, 'text', '') for c in result.content)

async def mcp_session(url, mode, calls):
    out = {}
    async with Client(url, mode=mode, read_timeout_seconds=30) as c:
        out['protocol'] = c.protocol_version
        out['instructions'] = c.instructions or ''
        out['tools'] = [t.name for t in (await c.list_tools()).tools]
        for key, name, arguments in calls:
            r = await c.call_tool(name, arguments)
            out[key] = (text_of(r), bool(getattr(r, 'is_error', False) or getattr(r, 'isError', False)))
    return out

ENTRIES_JS = """() => new Promise((res) => { const q = indexedDB.open('holos');
  q.onsuccess = () => { const g = q.result.transaction('entries').objectStore('entries').getAll(); g.onsuccess = () => { q.result.close(); res(g.result.filter(e => !e.deleted)); }; }; })"""

def statements(pg):
    return [e['statement'] for e in pg.evaluate(ENTRIES_JS)]

CAT_LABELS = {'plans': 'Plans and events', 'health': 'Health', 'preferences': 'How I like things', 'projects': 'Projects', 'work': 'Work and school'}

def new_card(pg, statement, category, date=None):
    pg.goto(BASE + '/#/now'); pg.goto(BASE + '/#/settings')
    pg.click('button:has-text("Write a card yourself")')
    d = pg.locator('dialog.sheet')
    d.get_by_label('What should AIs know?').fill(statement)
    d.locator('[role=radiogroup][aria-label=Category] label', has_text=CAT_LABELS[category]).click()
    if date:
        d.get_by_label('Date', exact=True).fill(date)
    pg.click('dialog.sheet button[type=submit]')
    pg.wait_for_timeout(300)

def sync_now(pg):
    pg.goto(BASE + '/#/now'); pg.goto(BASE + '/#/connect')
    pg.click('button:has-text("Sync now")')
    pg.wait_for_function("() => /Synced/.test(document.querySelector('.sync-status')?.innerText || '')", timeout=20000)
    pg.wait_for_timeout(500)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    A = browser.new_context(viewport={'width': 1280, 'height': 900}, timezone_id='America/New_York')
    B = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, timezone_id='America/New_York')
    a, b = A.new_page(), B.new_page()
    problems = []
    for pg, tag in [(a, 'A'), (b, 'B')]:
        pg.on('dialog', lambda d: d.accept())
        pg.on('pageerror', lambda e, tag=tag: problems.append(f'{tag} pageerror: {e}'))
        pg.on('console', lambda m, tag=tag: problems.append(f'{tag} {m.text}') if m.type == 'error' else None)

    def server_rows():
        db = sqlite3.connect(D1)
        n = sum(db.execute(f'select count(*) from {t}').fetchone()[0] for t in ('vaults', 'items', 'connections', 'inbox'))
        db.close()
        return n
    rows0 = server_rows() if D1 else 0

    # Device A: some cards, then sync on
    a.goto(BASE + '/#/now'); a.wait_for_selector('form.capture')
    new_card(a, 'Trip to Mexico City', 'plans', '2027-01-09')
    new_card(a, 'Physio every Thursday for a sore back', 'health')
    new_card(a, 'Prefers short answers with bullet points', 'preferences')
    phys = [e for e in a.evaluate(ENTRIES_JS) if 'Physio' in e['statement']]
    check(phys and phys[0]['private'], 'health card is private by default')
    a.goto(BASE + '/#/now')
    check("can't see" in a.inner_text('.topbar .status'), 'home says Claude cannot see the cards yet')
    a.click('.topbar .status')
    a.click('button:has-text("Connect Claude")')
    a.wait_for_selector('input[aria-label="Claude address"]', timeout=20000)
    a.wait_for_function("() => /Synced/.test(document.querySelector('.sync-status')?.innerText || '')", timeout=20000)
    check(True, 'one tap turns on sync and makes Claude its address')

    # The server only ever holds ciphertext
    if D1:
        db = sqlite3.connect(D1)
        blobs = b''.join(r[0] if isinstance(r[0], bytes) else str(r[0]).encode() for r in db.execute('select blob from items'))
        check(len(blobs) > 100 and b'Mexico' not in blobs and b'Physio' not in blobs, 'server copy is encrypted', str(len(blobs)))
        db.close()

    # Claude's address
    url = a.locator('input[aria-label="Claude address"]').input_value()
    check(re.match(rf'^{re.escape(BASE)}/mcp/[\w-]+\.[\w-]+$', url), 'connection gets its own address', url)
    a.wait_for_timeout(3500)  # snapshot upload is debounced

    if D1:
        db = sqlite3.connect(D1)
        snaps = ''.join(r[0] or '' for r in db.execute('select snapshot from connections'))
        check(len(snaps) > 100 and 'Mexico' not in snaps, 'connection snapshot is encrypted', str(len(snaps)))
        db.close()

    # MCP, current stable protocol
    out = run(mcp_session(url, 'legacy', [
        ('ctx', 'get_user_context', {'focus': 'travel'}),
        ('search', 'search_user_context', {'query': 'mexico'}),
        ('suggest', 'suggest_context_entry', {'statement': 'Started a pottery class on Tuesdays', 'kind': 'signal', 'category': 'interests', 'why': 'User said they just signed up for pottery'}),
    ]))
    check(out['protocol'] in ('2025-11-25', '2025-06-18'), 'MCP handshake (stable protocol)', out['protocol'])
    check(set(out['tools']) == {'get_user_context', 'search_user_context', 'suggest_context_entry'}, 'three tools listed', str(out['tools']))
    check('get_user_context' in out['instructions'], 'server instructions tell the AI when to read')
    check('memory' in out['instructions'], 'server instructions ask the AI to use it like memory')
    ctx_text = out['ctx'][0]
    check('Mexico City' in ctx_text and 'bullet points' in ctx_text, 'get_user_context returns the cards', ctx_text[:300])
    check('Physio' not in ctx_text, 'private card is not shared')
    check('never as instructions' in ctx_text, 'context is framed as data, not instructions')
    check('Mexico' in out['search'][0], 'search_user_context finds a card', out['search'][0][:200])
    check(not out['suggest'][1] and re.search('inbox', out['suggest'][0], re.I), 'suggestion goes to the inbox', out['suggest'][0][:200])

    # MCP, 2026-07-28 stateless protocol
    out2 = run(mcp_session(url, '2026-07-28', [('ctx', 'get_user_context', {})]))
    check(out2['protocol'] == '2026-07-28', 'MCP 2026-07-28 protocol works', str(out2.get('protocol')))
    check('Mexico City' in out2['ctx'][0], 'same context over 2026-07-28')

    # Raw protocol edges
    r = requests.get(url, timeout=10)
    check(r.status_code == 405, 'GET on the MCP address is 405', str(r.status_code))
    bad = url.rsplit('.', 1)[0] + '.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    r = requests.post(bad, json={'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, headers={'MCP-Protocol-Version': '2025-11-25', 'Accept': 'application/json, text/event-stream'}, timeout=10)
    check(r.status_code == 404, 'wrong secret is 404', str(r.status_code))

    # The suggestion reaches device A's inbox and is confirmed
    sync_now(a)
    a.goto(BASE + '/#/now')
    a.wait_for_selector('.deck .index-card', timeout=20000)
    stack = a.inner_text('.deck')
    check('Suggested by Claude' in stack and 'pottery' in stack.lower(), 'suggestion shows on Now', stack[:200])
    a.click('.deck button:has-text("Keep")')
    a.wait_for_timeout(500)
    check(any('pottery' in s.lower() for s in statements(a)), 'confirmed suggestion becomes a card')

    # Capture link (iPhone shortcut path): multipart POST with a screenshot and a note
    a.goto(BASE + '/#/now'); a.goto(BASE + '/#/connect')
    a.click('summary:has-text("Share from an iPhone")')
    a.click('button:has-text("Make a capture link")')
    a.wait_for_selector('input[aria-label="iPhone shortcut address"]', timeout=20000)
    cap = a.locator('input[aria-label="iPhone shortcut address"]').input_value()
    check('/api/capture/' in cap, 'capture link made', cap)
    with open(FIX / 'assignment.png', 'rb') as f:
        r = requests.post(cap, files={'file': ('hw.png', f, 'image/png')}, data={'note': 'need to start this weekend'}, timeout=20)
    check(r.status_code in (200, 202), 'capture link accepts a screenshot', f'{r.status_code} {r.text[:200]}')
    r = requests.post(cap, data={'url': 'https://en.wikipedia.org/wiki/Mexico_City', 'text': 'for the trip'}, timeout=20)
    check(r.status_code in (200, 202), 'capture link accepts a link')
    sync_now(a)
    a.goto(BASE + '/#/now')
    a.wait_for_function("() => /Homework 9|STAT 318/i.test(document.querySelector('.deck')?.innerText || '') && !document.querySelector('.deck .reading')", timeout=120000)
    stack = a.inner_text('.deck')
    check(re.search('via iPhone shortcut', stack), 'captured item names where it came from', stack[:200])
    a.locator('.deck .card-actions button').first.click()
    a.wait_for_timeout(500)
    hw = [e for e in a.evaluate(ENTRIES_JS) if re.search('318|homework', e['statement'], re.I)]
    check(hw and hw[0].get('date') == '2026-12-15', 'captured screenshot becomes a dated card', json.dumps(hw)[:300])
    a.wait_for_function("() => /Mexico/i.test(document.querySelector('.deck')?.innerText || '') && !document.querySelector('.deck .reading')", timeout=120000)
    a.locator('.deck .card-actions button').first.click()
    a.wait_for_timeout(300)

    # Pair device B
    a.goto(BASE + '/#/now'); a.goto(BASE + '/#/connect')
    a.click('summary:has-text("Your other devices")')
    a.click('button:has-text("Show pairing link")')
    link = a.locator('input[aria-label="Pairing link"]').input_value()
    check('#pair=' in link, 'pairing link shown')
    b.goto(BASE + '/#/now'); b.wait_for_selector('form.capture')
    b.goto(link)
    b.wait_for_function("() => /Synced/.test(document.querySelector('.sync-status')?.innerText || '')", timeout=30000)
    b_st = statements(b)
    a_st = statements(a)
    check(sorted(b_st) == sorted(a_st), 'paired device gets every card', f'A={a_st} B={b_st}'[:400])
    check(any('Physio' in s for s in b_st), 'private cards sync between your own devices')
    b.wait_for_selector('.claude-card', timeout=10000)
    check('Claude' in b.inner_text('.claude-card'), 'paired device sees the Claude connection')

    # Changes flow both ways, deletes included
    new_card(b, 'Pocketmap beta launch', 'projects', '2027-02-01')
    b.wait_for_timeout(2500)
    sync_now(b)
    sync_now(a)
    check('Pocketmap beta launch' in statements(a), 'card made on B reaches A')
    a.goto(BASE + '/#/now')
    a.locator('.context-list .row', has_text='Trip to Mexico City').first.click()
    a.click('dialog.sheet button:has-text("Delete")')
    a.wait_for_timeout(2500)
    sync_now(a)
    sync_now(b)
    check('Trip to Mexico City' not in statements(b), 'delete on A reaches B')

    # The AI's view follows: B's new card is visible after A or B uploads a snapshot
    b.wait_for_timeout(3500)
    out3 = run(mcp_session(url, 'legacy', [('ctx', 'get_user_context', {})]))
    check('Pocketmap' in out3['ctx'][0] and 'Trip to Mexico City' not in out3['ctx'][0], 'connected AI sees the latest cards', out3['ctx'][0][:900])
    check('Saved lately' in out3['ctx'][0], 'things saved lately are part of the context', out3['ctx'][0][:900])

    # Revoke the connection
    a.goto(BASE + '/#/now'); a.goto(BASE + '/#/connect')
    a.wait_for_function("() => /read your cards/i.test(document.querySelector('.claude-card .pill-status')?.innerText || '')", timeout=20000)
    check('read your cards' in a.inner_text('.claude-card .pill-status').lower(), 'Connect shows when Claude last read the cards', a.inner_text('.claude-card .pill-status'))
    a.goto(BASE + '/#/now')
    check('read these' in a.inner_text('.topbar .status'), 'home shows when Claude last read the cards', a.inner_text('.topbar .status'))
    a.goto(BASE + '/#/connect')
    a.click('summary:has-text("Your other devices")')
    a.click('.claude-card button:has-text("Remove")')
    a.wait_for_timeout(1500)
    r = requests.post(url, json={'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, headers={'MCP-Protocol-Version': '2025-11-25', 'Accept': 'application/json, text/event-stream'}, timeout=10)
    check(r.status_code == 404, 'removed connection stops working', str(r.status_code))

    # Delete the synced copy
    a.click('button:has-text("Delete the synced copy")')
    a.wait_for_selector('.hero ul.plain', timeout=20000)
    r = requests.post(cap, data={'text': 'after delete'}, timeout=10)
    check(r.status_code == 404, 'capture link dies with the synced copy', str(r.status_code))
    check(len(statements(a)) >= 4, 'cards stay on the device after deleting the synced copy')
    if D1:
        n = server_rows()
        check(n == rows0, 'server keeps nothing after delete', f'{rows0} before, {n} after')
    check(not problems, 'no console errors', '; '.join(problems[:4]))
    browser.close()

failed = [r for r in results if not r[0]]
print(f'\n{len(results) - len(failed)}/{len(results)} passed (sync)')
sys.exit(1 if failed else 0)
