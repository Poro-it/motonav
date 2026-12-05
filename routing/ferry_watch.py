#!/usr/bin/env python3
"""Keeps the boat timetables fresh, for the n8n workflow "MotoNav: boat timetables".

Runs in WSL as the user service motonav-ferry-watch and answers on the address
containers reach the host by (never on the LAN):

  GET /check   does both jobs and answers with JSON { ok, alerts, lines, page, pushed }

1. The feed lines: runs export_ferries.py (it downloads the national feed),
   checks the result, and sends the file to the server. A broken result is
   thrown away and the old file kept.
2. Soru - Triigi is written by hand in ferries-manual.json from the operator's
   page. The page is opened in the Windows browser (it is drawn by script) and
   compared with what we hold. A difference is reported, never applied: a
   changed page layout must not turn into wrong boat times.

n8n writes the answer into the vault; nothing here does.
"""
import json, os, re, shutil, subprocess, sys
from datetime import date, datetime, timedelta
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / 'app' / 'data' / 'ferries-estonia.json'
MANUAL = HERE / 'ferries-manual.json'
BIND = os.environ.get('FERRY_WATCH_BIND', '10.255.255.254')
PORT = int(os.environ.get('FERRY_WATCH_PORT', '7911'))
PUSH = os.environ.get('FERRY_WATCH_PUSH', '1') == '1'
EDGE = '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
SSH = '/mnt/c/Windows/System32/OpenSSH/ssh.exe'
KEY = os.environ.get('MOTONAV_KEY_WIN', '')  # Windows path of the server key
HOST = os.environ.get('MOTONAV_HOST', 'deploy@145.225.68.39')
PAGE = 'https://veeteed.com/#/et/content/trisor'
EXPECT = ('Kuivastu – Virtsu', 'Heltermaa – Rohuküla', 'Sõru – Triigi')
MIN_DAYS_AHEAD = 14
WEEK = ['esmaspäev', 'teisipäev', 'kolmapäev', 'neljapäev', 'reede', 'laupäev', 'pühapäev']


def feed(alerts):
    """Rebuilds the timetable file; returns what it now holds, per line."""
    old = DATA.read_bytes() if DATA.exists() else None
    run = subprocess.run([sys.executable, '-I', str(HERE / 'export_ferries.py'), 'estonia'], capture_output=True, text=True, timeout=900)
    problem = ''
    lines = []
    if run.returncode != 0:
        problem = 'the timetable feed could not be read: ' + (run.stderr.strip().splitlines() or ['no error text'])[-1]
    else:
        try:
            now = json.loads(DATA.read_text(encoding='utf-8'))
            names = [l['name'] for l in now['lines']]
            missing = [n for n in EXPECT if n not in names]
            if missing:
                problem = 'missing from the new timetable: ' + ', '.join(missing)
            soon = (date.today() + timedelta(days=MIN_DAYS_AHEAD)).strftime('%Y%m%d')
            for l in now['lines']:
                last = min(max(d) if d else '0' for d in l['days'])
                lines.append({'name': l['name'], 'until': last})
                if last < soon:
                    alerts.append(f"{l['name']}: the timetable only reaches {last}")
        except Exception as e:  # a half-written or odd file
            problem = f'the new timetable file is not readable: {e}'
    if problem:
        alerts.append(problem + '. The old timetable is kept.')
        if old is not None:
            DATA.write_bytes(old)
        return lines, False
    return lines, True


def push(alerts):
    if not PUSH or not KEY:
        return False
    remote = 'sudo tee /srv/motonav/data/ferries-estonia.json >/dev/null && sudo chown motonav:motonav /srv/motonav/data/ferries-estonia.json'
    with open(DATA, 'rb') as f:
        run = subprocess.run([SSH, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-i', KEY, HOST, remote], stdin=f, capture_output=True, timeout=120)
    if run.returncode != 0:
        alerts.append('the timetable could not be sent to the server: ' + run.stderr.decode('utf-8', 'replace').strip()[-200:])
        return False
    return True


class Rows(HTMLParser):
    """Table rows of a page as lists of cell text, plus all its text."""

    def __init__(self):
        super().__init__()
        self.rows, self.row, self.cell, self.text = [], None, None, []

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self.row = []
        elif tag in ('td', 'th') and self.row is not None:
            self.cell = []

    def handle_endtag(self, tag):
        if tag in ('td', 'th') and self.cell is not None:
            self.row.append(' '.join(self.cell))
            self.cell = None
        elif tag == 'tr' and self.row is not None:
            self.rows.append(self.row)
            self.row = None

    def handle_data(self, data):
        if data.strip():
            self.text.append(data.strip())
            if self.cell is not None:
                self.cell.append(data.strip())


def page(alerts):
    """Compares the operator's Soru - Triigi page with ferries-manual.json."""
    line = next(l for l in json.loads(MANUAL.read_text(encoding='utf-8'))['estonia'] if l['name'] == 'Sõru – Triigi')
    ours = {}
    for w in line['week']:
        for d in w['days']:
            ours[d] = (sorted(w['a']), sorted(w['b']))
    try:
        run = subprocess.run([EDGE, '--headless=new', '--disable-gpu', '--virtual-time-budget=25000', '--dump-dom', PAGE], capture_output=True, timeout=120)
        p = Rows()
        p.feed(run.stdout.decode('utf-8', 'replace'))
    except Exception as e:
        alerts.append(f'Sõru – Triigi: the operator page could not be opened ({e}). Check {PAGE}')
        return {'read': False}
    theirs = {}
    for r in p.rows:
        if len(r) >= 3 and r[0].strip().lower() in WEEK:
            theirs[WEEK.index(r[0].strip().lower())] = (sorted(re.findall(r'\d\d:\d\d', r[1])), sorted(re.findall(r'\d\d:\d\d', r[2])))
    since = re.search(r'Alates\s+(\d\d)\.(\d\d)\.(\d{4})', ' '.join(p.text))
    since = f'{since.group(3)}-{since.group(2)}-{since.group(1)}' if since else ''
    out = {'read': len(theirs) == 7, 'valid_from': since, 'same': False}
    if len(theirs) != 7 or not since:
        alerts.append(f'Sõru – Triigi: the timetable on the operator page could not be read (its layout may have changed). Check {PAGE}')
        return out
    diff = [f"{WEEK[d]}: page Sõru {' '.join(theirs[d][0])}, Triigi {' '.join(theirs[d][1])}; ours Sõru {' '.join(ours[d][0])}, Triigi {' '.join(ours[d][1])}" for d in range(7) if theirs[d] != ours.get(d)]
    if since != line['valid_from']:
        diff.insert(0, f"valid from {since} on the page, {line['valid_from']} in ours")
    out['same'] = not diff
    if diff:
        alerts.append('Sõru – Triigi: the operator page differs from routing/ferries-manual.json. ' + ' | '.join(diff))
    return out


def check():
    alerts = []
    lines, fresh = feed(alerts)
    pushed = push(alerts) if fresh else False
    seen = page(alerts)
    return {'ok': not alerts, 'at': datetime.now().strftime('%Y-%m-%d %H:%M'), 'alerts': alerts, 'lines': lines, 'page': seen, 'pushed': pushed}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/check':
            self.send_response(404)
            self.end_headers()
            return
        try:
            body = check()
        except Exception as e:
            body = {'ok': False, 'at': datetime.now().strftime('%Y-%m-%d %H:%M'), 'alerts': [f'the check itself failed: {e}'], 'lines': [], 'page': {}, 'pushed': False}
        raw = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == 'once':
        print(json.dumps(check(), ensure_ascii=False, indent=1))
    else:
        HTTPServer((BIND, PORT), Handler).serve_forever()
