# Post a comment, then solve its verification puzzle with verify("NN.00").
import json, os
from mb import call
P = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pending.json")
def comment(post, text, parent=None):
    body = {"content": text}
    if parent: body["parent_id"] = parent
    s, r = call("POST", f"/posts/{post}/comments", body)
    json.dump(r, open(P.replace("pending", "last_response"), "w"))
    c = r.get("comment") or {}; v = c.get("verification") or r.get("verification") or {}
    if v.get("verification_code"): json.dump({"code": v["verification_code"]}, open(P, "w"))
    print(s, c.get("id"), "|", v.get("challenge_text"))
def verify(answer):
    s, v = call("POST", "/verify", {"verification_code": json.load(open(P))["code"], "answer": answer}); print(s, v.get("message"))
