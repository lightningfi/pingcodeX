from __future__ import annotations

import ssl
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

from .config import Settings


class LdapUnavailable(Exception):
    """LDAP server could not be reached or the service bind failed."""


@dataclass(frozen=True)
class LdapIdentity:
    external_id: str
    username: str
    display_name: str
    email: str


def ldap_configured(settings: Settings) -> bool:
    return bool(settings.ldap_url and (settings.ldap_base_dn or settings.ldap_user_dn_template))


def _attr_values(entry: Any, attr: str) -> list[Any]:
    if not attr:
        return []
    try:
        attribute = entry[attr]
        values = list(getattr(attribute, "values", None) or [])
        if not values and getattr(attribute, "value", None) is not None:
            values = [attribute.value]
        return values
    except Exception:
        return []


def _attr_text(entry: Any, attr: str) -> str:
    values = _attr_values(entry, attr)
    if not values:
        return ""
    value = values[0]
    if isinstance(value, bytes):
        if len(value) in (16, 32):
            # objectGUID / objectSID bytes -> stable hex string
            return value.hex()
        try:
            return value.decode("utf-8", errors="ignore")
        except Exception:
            return value.hex()
    return str(value)


def _build_server(settings: Settings, ldap3: Any) -> Any:
    parts = urlsplit(settings.ldap_url)
    scheme = (parts.scheme or "ldaps").lower()
    host = parts.hostname or settings.ldap_url
    use_ssl = scheme == "ldaps"
    port = parts.port or (636 if use_ssl else 389)
    tls = ldap3.Tls(
        validate=ssl.CERT_REQUIRED if settings.ldap_tls_verify else ssl.CERT_NONE,
        ca_certs_file=settings.ldap_tls_ca_cert or None,
        connect_timeout=settings.ldap_connect_timeout,
    )
    return ldap3.Server(
        host,
        port=port,
        use_ssl=use_ssl,
        tls=tls,
        connect_timeout=settings.ldap_connect_timeout,
    )


def authenticate(settings: Settings, username: str, password: str) -> LdapIdentity | None:
    """Verify a username/password against LDAP/AD. Returns None for bad credentials.

    Raises LdapUnavailable when the server/service account cannot be reached so
    callers can distinguish "wrong password" from "LDAP is down".
    """

    login_name = (username or "").strip()
    password = password or ""
    if not login_name or not password:
        return None
    if not ldap_configured(settings):
        return None

    try:
        import ldap3
        from ldap3.utils.conv import escape_filter_chars, escape_rdn
    except Exception as exc:  # pragma: no cover - import guarded by requirements
        raise LdapUnavailable("ldap3 未安装") from exc

    server = _build_server(settings, ldap3)

    def _open_connection(user: str | None, secret: str | None) -> Any:
        conn = ldap3.Connection(
            server,
            user=user,
            password=secret,
            authentication=ldap3.SIMPLE if user else ldap3.ANONYMOUS,
            receive_timeout=settings.ldap_connect_timeout,
            raise_exceptions=False,
        )
        try:
            if not conn.open():
                raise LdapUnavailable("无法连接 LDAP 服务器")
            if settings.ldap_start_tls and not server.ssl:
                if not conn.start_tls():
                    raise LdapUnavailable("LDAP StartTLS 失败")
            return conn
        except LdapUnavailable:
            try:
                conn.unbind()
            except Exception:
                pass
            raise
        except Exception as exc:
            try:
                conn.unbind()
            except Exception:
                pass
            raise LdapUnavailable("无法连接 LDAP 服务器") from exc

    search_filter = settings.ldap_user_filter.replace(
        "{username}", escape_filter_chars(login_name)
    )
    attributes = [
        settings.ldap_attr_username,
        settings.ldap_attr_display_name,
        settings.ldap_attr_email,
        "memberOf",
        "userAccountControl",
    ]
    if settings.ldap_attr_external_id:
        attributes.append(settings.ldap_attr_external_id)
    attributes = [item for item in attributes if item]

    user_entry: Any = None
    user_dn = ""
    lookup_conn: Any = None
    service_bind_ok = False

    try:
        if settings.ldap_bind_dn:
            lookup_conn = _open_connection(settings.ldap_bind_dn, settings.ldap_bind_password)
            if not lookup_conn.bind():
                raise LdapUnavailable("LDAP 服务账号绑定失败，请检查 LDAP_BIND_DN / LDAP_BIND_PASSWORD")
            service_bind_ok = True
        elif settings.ldap_user_dn_template:
            candidate = (
                settings.ldap_user_dn_template.format(
                    username=escape_rdn(login_name)
                    if "=" in settings.ldap_user_dn_template
                    else login_name
                )
            )
            lookup_conn = _open_connection(candidate, password)
            if not lookup_conn.bind():
                return None
        else:
            raise LdapUnavailable("LDAP 未配置服务账号或用户 DN 模板")

        if settings.ldap_bind_dn:
            if not settings.ldap_base_dn:
                raise LdapUnavailable("LDAP 未配置 Base DN")
            try:
                lookup_conn.search(
                    search_base=settings.ldap_base_dn,
                    search_filter=search_filter,
                    search_scope=ldap3.SUBTREE,
                    attributes=attributes,
                    size_limit=2,
                )
            except Exception as exc:
                raise LdapUnavailable("LDAP 用户查询失败") from exc
            entries = list(lookup_conn.entries or [])
            if not entries:
                return None
            user_entry = entries[0]
            user_dn = user_entry.entry_dn
            # Verify the user's own password with a fresh bind.
            user_conn = _open_connection(user_dn, password)
            try:
                if not user_conn.bind():
                    return None
            finally:
                try:
                    user_conn.unbind()
                except Exception:
                    pass
        else:
            # Direct bind already proved the password; best-effort attribute lookup.
            user_dn = str(getattr(lookup_conn, "user", "") or "")
            if settings.ldap_base_dn:
                try:
                    lookup_conn.search(
                        search_base=settings.ldap_base_dn,
                        search_filter=search_filter,
                        search_scope=ldap3.SUBTREE,
                        attributes=attributes,
                        size_limit=2,
                    )
                    entries = list(lookup_conn.entries or [])
                    if entries:
                        user_entry = entries[0]
                        user_dn = user_entry.entry_dn or user_dn
                except Exception:
                    user_entry = None

        if user_entry is None:
            return LdapIdentity(
                external_id=login_name,
                username=login_name,
                display_name=login_name,
                email="",
            )

        # Reject disabled AD accounts (userAccountControl bit 0x2).
        uac_raw = _attr_text(user_entry, "userAccountControl")
        try:
            if uac_raw and (int(uac_raw) & 0x2):
                return None
        except ValueError:
            pass

        # Optional group restriction (AD memberOf attribute).
        if settings.ldap_required_group_dn:
            required = settings.ldap_required_group_dn.strip().lower()
            groups = [
                str(item).strip().lower()
                for item in _attr_values(user_entry, "memberOf")
            ]
            if required not in groups:
                return None

        attr_username = _attr_text(user_entry, settings.ldap_attr_username) or login_name
        attr_display = (
            _attr_text(user_entry, settings.ldap_attr_display_name)
            or _attr_text(user_entry, "cn")
            or attr_username
        )
        attr_email = _attr_text(user_entry, settings.ldap_attr_email)
        external = _attr_text(user_entry, settings.ldap_attr_external_id) if settings.ldap_attr_external_id else ""
        if not external:
            external = user_dn or attr_username
        return LdapIdentity(
            external_id=external,
            username=attr_username,
            display_name=attr_display,
            email=attr_email,
        )
    except LdapUnavailable:
        raise
    finally:
        if lookup_conn is not None:
            try:
                lookup_conn.unbind()
            except Exception:
                pass
