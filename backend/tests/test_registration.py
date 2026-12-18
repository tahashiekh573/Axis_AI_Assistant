"""Self-service registration: validation, uniqueness, rate limit, isolation and the shared company documents."""
from app.core.config import get_settings
from app.security.rate_limit import limiter


def _register(client, username="sara.k", name="Sara Khan", password="garden-lamp-42"):
    return client.post("/auth/register", json={"display_name": name, "username": username, "password": password})


def test_register_creates_member_and_signs_in(client):
    r = _register(client)
    assert r.status_code == 201
    body = r.json()
    assert body["user"]["username"] == "sara.k" and body["user"]["display_name"] == "Sara Khan"
    assert body["user"]["role"] == "member"
    me = client.get("/auth/me", headers={"Authorization": f"Bearer {body['access_token']}"})
    assert me.status_code == 200 and me.json()["user"]["display_name"] == "Sara Khan"
    # The same credentials work on the normal login endpoint.
    login = client.post("/auth/login", json={"username": "Sara.K", "password": "garden-lamp-42"})
    assert login.status_code == 200


def test_register_rejects_duplicates_reserved_and_invalid_input(client):
    assert _register(client).status_code == 201
    dup = _register(client, username="SARA.K")
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "USERNAME_TAKEN"
    assert _register(client, username="user-a").json()["error"]["code"] == "USERNAME_TAKEN"
    assert _register(client, username="ab").status_code == 422
    assert _register(client, username="bad name!").json()["error"]["code"] == "INVALID_USERNAME"
    assert _register(client, username="weak.one", password="aaaaaaaa").json()["error"]["code"] == "WEAK_PASSWORD"
    limiter.reset()  # the checks above count towards the per-address sign-up limit
    assert _register(client, username="short.pw", password="abc123").status_code == 422
    # No identity or role can be smuggled in.
    extra = client.post("/auth/register", json={"display_name": "X Y", "username": "x.y", "password": "garden-lamp-42",
                                                "role": "admin"})
    assert extra.status_code == 422


def test_registered_user_is_isolated_and_gets_company_documents_only(client, user_a):
    token = _register(client).json()["access_token"]
    me = {"Authorization": f"Bearer {token}"}
    assert client.get("/contacts", headers=me).json()["contacts"] == []
    assert client.get("/meetings", headers=me).json()["meetings"] == []
    docs = client.get("/documents", headers=me).json()["documents"]
    names = {d["filename"] for d in docs}
    assert "external_meetings_v2.txt" in names
    assert "private_user_b.txt" not in names and "ORCHID" not in str(docs)
    # The copies are the new user's own; user-a's documents are unchanged and not shared.
    a_ids = {d["id"] for d in client.get("/documents", headers=user_a).json()["documents"]}
    assert not a_ids & {d["id"] for d in docs}
    assert client.get(f"/documents/{next(iter(a_ids))}", headers=me).status_code == 404


def test_register_rate_limited_and_can_be_disabled(client, monkeypatch):
    codes = [_register(client, username=f"rate.{i}").status_code for i in range(8)]
    assert 429 in codes
    monkeypatch.setattr(get_settings(), "allow_registration", False)
    r = _register(client, username="closed.door")
    assert r.status_code == 403 and r.json()["error"]["code"] == "REGISTRATION_DISABLED"


# ---- Google / Microsoft sign-in (claims already validated by the Next.js server) ----

def _oauth(client, headers, **claims):
    body = {"provider": "google", "subject": "g-1001", "email": "zara.ahmed@example.com", "name": "Zara Ahmed", **claims}
    return client.post("/auth/oauth", json=body, headers=headers)


def test_oauth_requires_the_internal_service_token(client):
    assert _oauth(client, {}).status_code == 401
    assert _oauth(client, {"X-Internal-Token": "wrong"}).status_code == 401


def test_oauth_first_sign_in_creates_account_then_reuses_it(client, internal):
    first = _oauth(client, internal)
    assert first.status_code == 200
    u = first.json()["user"]
    assert u["display_name"] == "Zara Ahmed" and u["username"] == "zara.ahmed" and u["role"] == "member"
    me = {"Authorization": f"Bearer {first.json()['access_token']}"}
    assert client.get("/auth/me", headers=me).status_code == 200
    assert "external_meetings_v2.txt" in {d["filename"] for d in client.get("/documents", headers=me).json()["documents"]}
    # Same provider + subject → same account, even if the e-mail or name changed at the provider.
    again = _oauth(client, internal, email="new@example.com", name="Zara A.")
    assert again.json()["user"]["id"] == u["id"]


def test_oauth_never_links_accounts_by_email(client, internal):
    g = _oauth(client, internal).json()["user"]
    m = _oauth(client, internal, provider="microsoft", subject="ms-77").json()["user"]  # same e-mail, other provider
    assert g["id"] != m["id"] and m["username"] != g["username"]
    # A local account with a matching username is not taken over either.
    local = client.post("/auth/register", json={"display_name": "Local Sam", "username": "sam.local", "password": "garden-lamp-42"})
    o = _oauth(client, internal, subject="g-2002", email="sam.local@example.com", name="Sam").json()["user"]
    assert o["id"] != local.json()["user"]["id"] and o["username"].startswith("sam.local-")


def test_oauth_account_cannot_sign_in_with_a_password_and_rejects_bad_input(client, internal):
    u = _oauth(client, internal).json()["user"]
    r = client.post("/auth/login", json={"username": u["username"], "password": "anything-at-all"})
    assert r.status_code == 401
    assert _oauth(client, internal, provider="github").status_code == 422
    assert _oauth(client, internal, role="admin").status_code == 422
