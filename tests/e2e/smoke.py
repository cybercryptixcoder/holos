"""Loads every view at desktop and phone sizes, fails on console errors or CSP violations, saves screenshots."""
import sys, pathlib
from playwright.sync_api import sync_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8788'
OUT = pathlib.Path(__file__).parent / 'out'
OUT.mkdir(exist_ok=True)
ROUTES = ['now', 'cards', 'brief', 'connect', 'import', 'settings']
problems = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    for label, vp in [('desktop', {'width': 1280, 'height': 800}), ('phone', {'width': 390, 'height': 844})]:
        ctx = b.new_context(viewport=vp, device_scale_factor=1 if label == 'desktop' else 2)
        pg = ctx.new_page()
        pg.on('console', lambda m: problems.append(f'{label} console {m.type}: {m.text}') if m.type in ('error', 'warning') else None)
        pg.on('pageerror', lambda e: problems.append(f'{label} pageerror: {e}'))
        pg.goto(BASE + '/#/now')
        pg.wait_for_timeout(1200)
        for r in ROUTES:
            pg.goto(f'{BASE}/#/{r}')
            pg.wait_for_timeout(700)
            pg.screenshot(path=str(OUT / f'{label}-{r}.png'), full_page=True)
        ctx.close()
    b.close()
print('\n'.join(problems) or 'clean')
