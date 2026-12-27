from __future__ import annotations

import pytest

from app.errors import AppError
from app.security import (
    TokenCipher,
    hash_secret,
    new_secret,
    normalize_base_url,
    workspace_key_for,
)


def test_normalize_base_url_variants():
    assert normalize_base_url("https://Open.PingCode.com/") == "https://open.pingcode.com"
    assert normalize_base_url("https://example.test:443/api/v2/") == "https://example.test/api"
    assert normalize_base_url("http://127.0.0.1:8000/prefix/") == "http://127.0.0.1:8000/prefix"
    assert normalize_base_url("http://[::1]:9000") == "http://[::1]:9000"


@pytest.mark.parametrize(
    "value",
    [
        "",
        "open.pingcode.com",
        "ftp://open.pingcode.com",
        "https://user:pass@open.pingcode.com",
        "https://open.pingcode.com?x=1",
        "https://open.pingcode.com/#frag",
        "https://",
        "x" * 600,
    ],
)
def test_normalize_base_url_rejects_bad_values(value):
    with pytest.raises(AppError) as exc:
        normalize_base_url(value)
    assert exc.value.code == "INVALID_API_ROOT"


def test_token_cipher_round_trip_and_tamper(tmp_path):
    cipher = TokenCipher(tmp_path, "a-strong-secret")
    plaintext = "pat_this_must_never_appear_in_ciphertext"
    encrypted = cipher.encrypt(plaintext)
    assert plaintext not in encrypted
    assert cipher.decrypt(encrypted) == plaintext
    with pytest.raises(AppError) as exc:
        cipher.decrypt(encrypted[:-3] + "abc")
    assert exc.value.code == "SESSION_INVALID"


def test_auto_generated_secret_is_persisted_and_reused(tmp_path):
    first = TokenCipher(tmp_path, None)
    ciphertext = first.encrypt("persisted-token")
    second = TokenCipher(tmp_path, None)
    assert second.decrypt(ciphertext) == "persisted-token"
    assert (tmp_path / ".session_secret").is_file()


def test_hash_and_secret_helpers_are_deterministic():
    assert hash_secret("abc") == hash_secret("abc")
    assert hash_secret("abc") != hash_secret("abcd")
    assert len(new_secret()) >= 32
    assert workspace_key_for("https://open.pingcode.com") == "pc:https://open.pingcode.com"
