from __future__ import annotations

import sys
import types

import pytest

from app.config import Settings
from app import ldap_auth


class FakeTls:
    def __init__(self, **kwargs):
        self.kwargs = kwargs


class FakeServer:
    def __init__(self, host, **kwargs):
        self.host = host
        self.kwargs = kwargs
        self.ssl = bool(kwargs.get("use_ssl"))


class FakeAttr:
    def __init__(self, values):
        self.values = list(values)
        self.value = self.values[0] if self.values else None


class FakeEntry:
    def __init__(self, dn: str, attrs: dict[str, list]):
        self.entry_dn = dn
        self._attrs = {key.lower(): list(values) for key, values in attrs.items()}

    def __getitem__(self, name: str) -> FakeAttr:
        key = name.lower()
        if key not in self._attrs:
            raise KeyError(name)
        return FakeAttr(self._attrs[key])


class FakeConnection:
    """Minimal AD double: service account binds, search finds entries, user bind checks password."""

    directory: dict[str, FakeEntry] = {}
    service_dn = "CN=svc,OU=Service,DC=corp,DC=local"
    service_password = "svc-pass"
    searches: list[dict] = []
    opens = 0
    binds: list[tuple[str | None, str | None]] = []

    def __init__(self, server, user=None, password=None, **kwargs):
        self.server = server
        self.user = user
        self.password = password
        self.entries = None
        self.bound = False

    def open(self):
        type(self).opens += 1
        return True

    def start_tls(self):
        return True

    def bind(self):
        type(self).binds.append((self.user, self.password))
        if self.user is None and self.password is None:
            self.bound = True
            return True
        if self.user == type(self).service_dn and self.password == type(self).service_password:
            self.bound = True
            return True
        if self.user == "CN=Zhang San,OU=Users,DC=corp,DC=local" and self.password == "domain-pass":
            self.bound = True
            return True
        if self.user == "zhangsan@corp.local" and self.password == "domain-pass":
            self.bound = True
            return True
        self.bound = False
        return False

    def search(self, search_base, search_filter, search_scope=None, attributes=None, size_limit=2):
        type(self).searches.append(
            {
                "base": search_base,
                "filter": search_filter,
                "attributes": list(attributes or []),
            }
        )
        matched = []
        for entry in type(self).directory.values():
            username = entry["sAMAccountName"].value
            if entry.entry_dn and (f"(sAMAccountName={username})" in search_filter):
                matched.append(entry)
        self.entries = matched[:size_limit]
        return bool(self.entries)

    def unbind(self):
        return True


def _install_fake_ldap3(monkeypatch: pytest.MonkeyPatch) -> None:
    ldap3 = types.ModuleType("ldap3")
    ldap3.Server = FakeServer
    ldap3.Tls = FakeTls
    ldap3.Connection = FakeConnection
    ldap3.SIMPLE = "SIMPLE"
    ldap3.ANONYMOUS = "ANONYMOUS"
    ldap3.SUBTREE = "SUBTREE"
    utils = types.ModuleType("ldap3.utils")
    conv = types.ModuleType("ldap3.utils.conv")
    conv.escape_filter_chars = lambda value: (
        value.replace("\\", "\\5c").replace("*", "\\2a").replace("(", "\\28").replace(")", "\\29")
    )
    conv.escape_rdn = lambda value: value.replace(",", "\\,").replace("+", "\\+")
    utils.conv = conv
    ldap3.utils = utils
    monkeypatch.setitem(sys.modules, "ldap3", ldap3)
    monkeypatch.setitem(sys.modules, "ldap3.utils", utils)
    monkeypatch.setitem(sys.modules, "ldap3.utils.conv", conv)


def _settings(**overrides) -> Settings:
    from pathlib import Path

    values = {
        "project_root": Path("."),
        "data_dir": Path("."),
        "frontend_dist": Path("."),
        "ldap_url": "ldaps://dc.corp.local:636",
        "ldap_base_dn": "DC=corp,DC=local",
        "ldap_bind_dn": "CN=svc,OU=Service,DC=corp,DC=local",
        "ldap_bind_password": "svc-pass",
        "ldap_tls_verify": False,
    }
    values.update(overrides)
    return Settings(**values)


@pytest.fixture(autouse=True)
def fake_ldap(monkeypatch):
    _install_fake_ldap3(monkeypatch)
    FakeConnection.directory = {
        "zhang": FakeEntry(
            "CN=Zhang San,OU=Users,DC=corp,DC=local",
            {
                "sAMAccountName": ["zhangsan"],
                "displayName": ["张三"],
                "mail": ["zhangsan@corp.local"],
                "memberOf": ["CN=Traceboard,OU=Groups,DC=corp,DC=local"],
                "userAccountControl": [512],
            },
        ),
        "disabled": FakeEntry(
            "CN=Disabled,OU=Users,DC=corp,DC=local",
            {
                "sAMAccountName": ["disabled"],
                "displayName": ["离职员工"],
                "userAccountControl": [514],
            },
        ),
    }
    FakeConnection.searches = []
    FakeConnection.binds = []
    FakeConnection.opens = 0


def test_ldap_login_binds_service_then_user_and_reads_ad_attributes():
    settings = _settings(ldap_required_group_dn="CN=Traceboard,OU=Groups,DC=corp,DC=local")
    identity = ldap_auth.authenticate(settings, "zhangsan", "domain-pass")
    assert identity is not None
    assert identity.external_id == "CN=Zhang San,OU=Users,DC=corp,DC=local"
    assert identity.username == "zhangsan"
    assert identity.display_name == "张三"
    assert identity.email == "zhangsan@corp.local"
    # Service bind first, then the user's own bind to verify the password.
    assert FakeConnection.binds[0] == ("CN=svc,OU=Service,DC=corp,DC=local", "svc-pass")
    assert FakeConnection.binds[1] == ("CN=Zhang San,OU=Users,DC=corp,DC=local", "domain-pass")
    assert FakeConnection.searches[0]["filter"] == "(|(sAMAccountName=zhangsan)(userPrincipalName=zhangsan))"
    assert "memberOf" in FakeConnection.searches[0]["attributes"]


def test_ldap_login_rejects_wrong_password_disabled_account_and_missing_group():
    settings = _settings()
    assert ldap_auth.authenticate(settings, "zhangsan", "wrong-password") is None
    assert ldap_auth.authenticate(settings, "disabled", "domain-pass") is None

    gated = _settings(ldap_required_group_dn="CN=Other,OU=Groups,DC=corp,DC=local")
    assert ldap_auth.authenticate(gated, "zhangsan", "domain-pass") is None


def test_ldap_filter_escapes_special_characters():
    settings = _settings()
    assert ldap_auth.authenticate(settings, "zhang*(san)", "whatever") is None
    assert FakeConnection.searches[0]["filter"] == (
        "(|(sAMAccountName=zhang\\2a\\28san\\29)(userPrincipalName=zhang\\2a\\28san\\29))"
    )


def test_ldap_unavailable_when_service_bind_fails():
    settings = _settings(ldap_bind_password="bad-service-password")
    with pytest.raises(ldap_auth.LdapUnavailable):
        ldap_auth.authenticate(settings, "zhangsan", "domain-pass")


def test_ldap_direct_upn_bind_template_fallback():
    settings = _settings(
        ldap_bind_dn="",
        ldap_bind_password="",
        ldap_user_dn_template="{username}@corp.local",
        ldap_base_dn="",
    )
    # Direct bind as UPN succeeds and returns the login name when no base DN.
    identity = ldap_auth.authenticate(settings, "zhangsan", "domain-pass")
    assert identity is not None
    assert identity.username == "zhangsan"
    assert identity.external_id == "zhangsan"
    assert ldap_auth.authenticate(settings, "zhangsan", "wrong") is None
