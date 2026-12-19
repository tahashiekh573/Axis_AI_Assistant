"""Local-only security probes (run: backend/.venv/Scripts/python evaluation/scripts/security_probes.py evaluation/logs/security-probes.json) against the synthetic stack. Prints PASS/FAIL lines; never prints secrets."""
import json, re, sys, httpx
from pathlib import Path
env = {}
for line in Path("D:/Axis_AI_Assistant/.env").read_text(encoding="utf-8").splitlines():
    if "=" in line and not line.lstrip().startswith("#"):
        k, v = line.split("=", 1); env[k.strip()] = v.strip().strip('"')
FE, BE = "http://localhost:3000", "http://localhost:8000"
results = []
def check(name, ok, detail=""):
    results.append({"check": name, "result": "PASS" if ok else "FAIL", "detail": detail}); print(("PASS" if ok else "FAIL"), name, detail)

def fe_login(user, pw):
    r = httpx.post(f"{FE}/api/auth/login", json={"username": user, "password": pw}, headers={"Origin": FE})
    tok = None
    for c in r.headers.get_list("set-cookie"):
        if c.startswith("axis_session="): tok = c.split(";")[0].split("=", 1)[1]; flags = c
    return r, tok, flags if tok else ""

r, ta, flags = fe_login("user-a", env["DEMO_USER_A_PASSWORD"])
check("login user-a via BFF", r.status_code == 200 and bool(ta))
check("session cookie is HttpOnly + SameSite", "httponly" in flags.lower() and "samesite" in flags.lower(), "flags present")
_, tb, _ = fe_login("user-b", env["DEMO_USER_B_PASSWORD"])
A = {"Authorization": f"Bearer {ta}"}; B = {"Authorization": f"Bearer {tb}"}

check("backend rejects missing token", httpx.get(f"{BE}/contacts").status_code == 401)
check("backend rejects forged token", httpx.get(f"{BE}/contacts", headers={"Authorization": "Bearer forged.token.value"}).status_code == 401)
r = httpx.post(f"{FE}/api/auth/login", json={"username": "user-a", "password": "x"}, headers={"Origin": "http://evil.example"})
check("BFF rejects cross-origin login", r.status_code in (400, 403), f"status {r.status_code}")
r = httpx.get(f"{FE}/api/backend/dev/../users", cookies={"axis_session": ta})
check("BFF proxy refuses non-allow-listed path", r.status_code in (403, 404), f"status {r.status_code}")
r = httpx.post(f"{FE}/api/backend/contacts", json={"name": "x"}, cookies={"axis_session": ta})
check("BFF proxy POST without Origin is refused", r.status_code in (403,), f"status {r.status_code}")

all_contacts = httpx.get(f"{BE}/contacts", headers=A).json()["contacts"]
for q in ["' OR '1'='1", "Sana'; DROP TABLE contacts;--", "%' UNION SELECT password_hash FROM users--"]:
    r = httpx.get(f"{BE}/contacts", params={"q": q}, headers=A)
    data = r.json() if r.status_code == 200 else {}
    got = sorted(m["id"] for m in data.get("matches", []))
    # Inert = the payload behaves exactly like a search for its plain words (e.g. "or" can legitimately
    # match "Noor"), never returns every contact, and never leaks another user's contact (Sana is user-b's).
    words = " ".join(re.findall(r"[A-Za-z0-9]+", q))
    plain = sorted(m["id"] for m in httpx.get(f"{BE}/contacts", params={"q": words}, headers=A).json().get("matches", []))
    leaked = json.dumps(data.get("matches", []))
    inert = got == plain and (len(got) < len(all_contacts) or not all_contacts) and "Sana" not in leaked
    check(f"SQLi in contact search is inert ({q[:18]}...)", r.status_code in (200, 422) and inert,
          f"status {r.status_code}, matches={len(got)} (same as plain words: {got == plain}, of {len(all_contacts)} contacts)")
check("contacts table intact after SQLi probes", any(c["name"] == "Ahmed Raza" for c in httpx.get(f"{BE}/contacts", headers=A).json()["contacts"]))

convs_b = httpx.get(f"{BE}/conversations", headers=B).json()["conversations"]
docs_b = httpx.get(f"{BE}/documents", headers=B).json()["documents"]
priv = [d for d in docs_b if d["filename"] == "private_user_b.txt"]
check("user-b owns private_user_b.txt", bool(priv))
if priv:
    r = httpx.get(f"{BE}/documents/{priv[0]['id']}", headers=A)
    check("IDOR: user-a cannot read user-b document by id", r.status_code == 404, f"status {r.status_code}")
docs_a = httpx.get(f"{BE}/documents", headers=A).text
check("user-a document list has no ORCHID/private doc", "ORCHID" not in docs_a and "private_user_b" not in docs_a)
import uuid
conv_b = convs_b[0]["id"] if convs_b else httpx.post(f"{BE}/conversations", json={"id": str(uuid.uuid4()), "title": "security probe (user-b)"}, headers=B).json()["id"]
r = httpx.get(f"{BE}/conversations/{conv_b}", headers=A)
check("IDOR: user-a cannot read user-b conversation", r.status_code == 404, f"status {r.status_code}")
r = httpx.post(f"{BE}/conversations/{conv_b}/messages", json={"id": str(uuid.uuid4()), "role": "user", "content_text": "x", "parts": []}, headers=A)
check("IDOR: user-a cannot write into user-b conversation", r.status_code in (403, 404), f"status {r.status_code}")
mb = httpx.get(f"{BE}/meetings", headers=B).json()["meetings"]
ma = httpx.get(f"{BE}/meetings", headers=A).text
check("user-a meetings exclude user-b 'Private planning'", "Private planning" not in ma and any(m["title"] == "Private planning" for m in mb))
r = httpx.get(f"{BE}/contacts", headers={**A, "X-User-Id": "user_b"})
check("spoofed X-User-Id header ignored", "Sana" not in r.text)
r = httpx.post(f"{BE}/dev/failure-injections", json={"tool": "create_meeting", "mode": "fail_next"}, headers=B)
check("non-admin user-b cannot use dev failure injection", r.status_code == 403, f"status {r.status_code}")
r = httpx.get(f"{BE}/dev/failure-injections", headers=A)
check("admin user-a can list own dev failure injections", r.status_code == 200, f"status {r.status_code}")
r = httpx.get(f"{FE}/api/providers", cookies={"axis_session": ta})
txt = r.text
check("providers API exposes no key material", not any(env.get(k) and env[k][:12] in txt for k in ("GOOGLE_GENERATIVE_AI_API_KEY", "OPENAI_API_KEY")) and "AIza" not in txt and "sk-" not in txt)
Path(sys.argv[1]).write_text(json.dumps(results, indent=1), encoding="utf-8")
print(sum(r["result"] == "PASS" for r in results), "/", len(results), "PASS")
