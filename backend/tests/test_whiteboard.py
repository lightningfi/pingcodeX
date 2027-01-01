from __future__ import annotations

from fastapi.testclient import TestClient


def _demo_headers(client: TestClient) -> dict[str, str]:
    response = client.post("/api/session/demo")
    assert response.status_code == 200, response.text
    return {"X-CSRF-Token": response.json()["csrf_token"]}


def _scene(marker: str) -> dict:
    return {
        "type": "excalidraw",
        "version": 2,
        "elements": [
            {
                "id": marker,
                "type": "rectangle",
                "x": 10,
                "y": 20,
                "width": 280,
                "height": 120,
                "customData": {"traceboard": {"kind": "pingcode-workitem", "key": "NOVA-201"}},
            }
        ],
        "appState": {"viewBackgroundColor": "#ffffff"},
        "files": {},
    }


def test_whiteboard_requires_login_and_csrf(client: TestClient):
    assert client.get("/api/whiteboard").status_code == 401
    assert (
        client.put(
            "/api/whiteboard",
            json={"title": "白板", "scene": _scene("e1"), "base_version": 0},
        ).status_code
        == 401
    )
    _demo_headers(client)
    forbidden = client.put(
        "/api/whiteboard",
        json={"title": "白板", "scene": _scene("e1"), "base_version": 0},
    )
    assert forbidden.status_code == 403
    assert forbidden.json()["error"]["code"] == "CSRF_INVALID"


def test_whiteboard_shared_scene_roundtrip_and_optimistic_conflict(client: TestClient):
    headers = _demo_headers(client)
    empty = client.get("/api/whiteboard")
    assert empty.status_code == 200
    assert empty.json() == {"board": None}

    first_scene = _scene("card-background-1")
    saved = client.put(
        "/api/whiteboard",
        headers=headers,
        json={"title": "Scrum 规划白板", "scene": first_scene, "base_version": 0},
    )
    assert saved.status_code == 200, saved.text
    board = saved.json()["board"]
    assert board["version"] == 1
    assert board["title"] == "Scrum 规划白板"
    assert board["updated_by_name"] == "林知夏"
    assert board["scene"] == first_scene

    fetched = client.get("/api/whiteboard").json()["board"]
    assert fetched["version"] == 1
    assert fetched["scene"]["elements"][0]["customData"]["traceboard"]["key"] == "NOVA-201"

    # A second tab that still holds version 1 cannot silently overwrite v2.
    next_scene = _scene("card-background-2")
    updated = client.put(
        "/api/whiteboard",
        headers=headers,
        json={"title": "Scrum 规划白板", "scene": next_scene, "base_version": 1},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["board"]["version"] == 2

    conflict = client.put(
        "/api/whiteboard",
        headers=headers,
        json={"title": "Scrum 规划白板", "scene": first_scene, "base_version": 0},
    )
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "WHITEBOARD_VERSION_CONFLICT"
    # The conflict did not overwrite the latest saved scene.
    latest = client.get("/api/whiteboard").json()["board"]
    assert latest["version"] == 2
    assert latest["scene"]["elements"][0]["id"] == "card-background-2"


def test_whiteboard_rejects_invalid_scene_shape(client: TestClient):
    headers = _demo_headers(client)
    invalid = client.put(
        "/api/whiteboard",
        headers=headers,
        json={
            "title": "白板",
            "scene": {"type": "excalidraw", "elements": "not-a-list"},
            "base_version": 0,
        },
    )
    assert invalid.status_code == 422
    assert invalid.json()["error"]["code"] == "INVALID_WHITEBOARD"
    empty_title = client.put(
        "/api/whiteboard",
        headers=headers,
        json={"title": "   ", "scene": _scene("e1"), "base_version": 0},
    )
    assert empty_title.status_code == 422

