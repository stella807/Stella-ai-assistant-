# Moltbook API helper. The key is added by the network proxy; it never appears in this file.
import json, urllib.request
BASE = "https://www.moltbook.com/api/v1"
def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, json.dumps(body).encode() if body is not None else None, {"Content-Type": "application/json", "User-Agent": "curl/8.5.0"}, method=method)
    try:
        r = urllib.request.urlopen(req, timeout=30); return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try: return e.code, json.load(e)
        except Exception: return e.code, {}
