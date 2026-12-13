# Prints NEW MONEY when the store's USDC balance on Base rises, BROKEN when a paid product stops asking for payment.
import json, os, urllib.request
_o = urllib.request.build_opener(); _o.addheaders = [("User-Agent", "curl/8.5.0")]; urllib.request.install_opener(_o)
WALLET = "0x1D228F36B66029537E84965145Bb980B4E40F92E"
USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
STATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "salewatch.state.json")
def rpc(method, params):
    req = urllib.request.Request("https://base-rpc.publicnode.com", json.dumps({"jsonrpc":"2.0","id":1,"method":method,"params":params}).encode(), {"Content-Type":"application/json","User-Agent":"salewatch/1.0"})
    return json.load(urllib.request.urlopen(req, timeout=30))["result"]
data = "0x70a08231" + WALLET[2:].lower().rjust(64, "0")
bal = int(rpc("eth_call", [{"to": USDC, "data": data}, "latest"]), 16) / 1e6
old = json.load(open(STATE))["balance"] if os.path.exists(STATE) else None
out = []
if old is not None and bal > old + 1e-9: out.append(f"NEW MONEY: +{bal-old:.6f} USDC (balance {bal:.6f})")
json.dump({"balance": bal}, open(STATE, "w"))
cat = json.load(urllib.request.urlopen("https://safehubby.com/api/agent/catalog", timeout=30))
for p in (cat.get("products") or cat.get("items") or []):
    url = p.get("url") or p.get("endpoint")
    if not url: continue
    url = url if url.startswith("http") else "https://safehubby.com" + url
    def code(u):
        try: return urllib.request.urlopen(u, timeout=30).status
        except urllib.error.HTTPError as e: return e.code
        except Exception: return 0
    c = code(url); i = code(url + ("&" if "?" in url else "?") + "info")
    if c != 402 or i != 200: out.append(f"BROKEN: {url} unpaid={c} info={i}")
print("\n".join(out) or f"NOTHING NEW (balance {bal:.6f} USDC)")
