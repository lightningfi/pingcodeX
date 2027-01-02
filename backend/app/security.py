from __future__ import annotations

import base64
import hashlib
import os
import secrets
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from cryptography.fernet import Fernet, InvalidToken

from .errors import AppError


def hash_secret(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def new_secret(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def normalize_base_url(raw: str) -> str:
    """Validate and canonicalise a PingCode API root.

    Only the scheme, host, optional port and optional path prefix are kept. Query
    strings, fragments and embedded credentials are rejected.
    """

    value = (raw or "").strip()
    if not value:
        raise AppError(400, "INVALID_API_ROOT", "请填写 PingCode API 根地址。")
    if len(value) > 500:
        raise AppError(400, "INVALID_API_ROOT", "PingCode API 根地址过长。")
    parts = urlsplit(value)
    if parts.scheme.lower() not in {"http", "https"}:
        raise AppError(
            400, "INVALID_API_ROOT", "PingCode API 根地址必须以 http:// 或 https:// 开头。"
        )
    if not parts.hostname:
        raise AppError(400, "INVALID_API_ROOT", "PingCode API 根地址缺少主机名。")
    if parts.username or parts.password:
        raise AppError(400, "INVALID_API_ROOT", "API 根地址中不能包含用户名或密码。")
    if parts.query or parts.fragment:
        raise AppError(400, "INVALID_API_ROOT", "API 根地址不能包含查询参数或锚点。")
    scheme = parts.scheme.lower()
    host = parts.hostname.lower()
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    port = parts.port
    default_port = 443 if scheme == "https" else 80
    netloc = host if port in (None, default_port) else f"{host}:{port}"
    path = (parts.path or "").rstrip("/")
    if path.lower().endswith("/v2"):
        path = path[:-3].rstrip("/")
    return urlunsplit((scheme, netloc, path, "", ""))


def workspace_key_for(base_url: str) -> str:
    """One workspace per API root. The deployment is intended to be single-tenant."""

    return f"pc:{base_url}"


def _load_or_create_secret(data_dir: Path, app_secret: str | None) -> str:
    if app_secret and app_secret.strip():
        return app_secret.strip()
    data_dir.mkdir(parents=True, exist_ok=True)
    secret_file = data_dir / ".session_secret"
    if secret_file.exists():
        value = secret_file.read_text(encoding="utf-8").strip()
        if value:
            return value
    value = new_secret(48)
    secret_file.write_text(value, encoding="utf-8")
    try:
        os.chmod(secret_file, 0o600)
    except OSError:
        pass
    return value


class TokenCipher:
    """Encrypts the PAT and session metadata at rest with Fernet (AES-128-CBC + HMAC)."""

    def __init__(self, data_dir: Path, app_secret: str | None) -> None:
        secret = _load_or_create_secret(data_dir, app_secret)
        digest = hashlib.sha256(secret.encode("utf-8")).digest()
        key = base64.urlsafe_b64encode(digest)
        self._fernet = Fernet(key)

    def encrypt(self, plaintext: str) -> str:
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")

    def decrypt(self, ciphertext: str) -> str:
        try:
            return self._fernet.decrypt(ciphertext.encode("ascii")).decode("utf-8")
        except (InvalidToken, ValueError) as exc:
            raise AppError(
                401, "SESSION_INVALID", "会话已失效，请重新使用个人令牌登录。"
            ) from exc

    def wipe(self) -> None:
        """Release key material held in memory (used only by tests)."""

        self._fernet = Fernet(Fernet.generate_key())


def hash_password(password: str) -> str:
    """Hash a local account password with scrypt (stdlib, no extra dependency)."""

    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32
    )
    return "scrypt$16384$8$1$" + base64.b64encode(salt).decode("ascii") + "$" + base64.b64encode(derived).decode("ascii")


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n_raw, r_raw, p_raw, salt_b64, hash_b64 = stored.split("$", 5)
        if scheme != "scrypt":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(hash_b64)
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_raw),
            r=int(r_raw),
            p=int(p_raw),
            dklen=len(expected),
        )
        return secrets.compare_digest(derived, expected)
    except Exception:
        return False
