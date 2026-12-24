#!/usr/bin/env python3
# Smart Mix 번들 ID와 App Store Connect 앱이 없으면 등록합니다.
# 비밀 값은 출력하지 않습니다.

from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from cryptography.hazmat.primitives import serialization
import jwt

IOS_BUNDLE = "com.anyplan75.smartmix"
MAC_BUNDLE = "com.anyplan75.smartmix.mac"
IOS_NAME = "Smart Mix"
MAC_NAME = "Smart Mix Mac"
IOS_SKU = "smartmix-ios"
MAC_SKU = "smartmix-mac"


def load_token() -> str:
    key_dir = Path.home() / ".appstoreconnect" / "private_keys"
    metas = list(key_dir.glob("*.txt"))
    if not metas:
        raise SystemExit("이름 파일이 없습니다.")
    vals: dict[str, str] = {}
    for line in metas[0].read_text().splitlines():
        if "=" not in line or line.strip().startswith("#"):
            continue
        key, value = line.split("=", 1)
        vals[key.strip()] = value.strip().strip('"').strip("'")
    key_id = vals.get("ASC_KEY_ID")
    issuer = vals.get("ASC_ISSUER_ID")
    if not key_id or not issuer:
        raise SystemExit("열쇠 이름 항목이 없습니다.")
    key_path = key_dir / f"AuthKey_{key_id}.p8"
    if not key_path.is_file():
        raise SystemExit("비공개 열쇠 파일이 없습니다.")
    private_key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
    now = int(time.time())
    token = jwt.encode(
        {"iss": issuer, "iat": now, "exp": now + 1100, "aud": "appstoreconnect-v1"},
        private_key,
        algorithm="ES256",
        headers={"kid": key_id, "typ": "JWT"},
    )
    return token.decode() if isinstance(token, bytes) else token


TOKEN = load_token()


def call(method: str, url: str, body: dict | None = None) -> tuple[int, dict]:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as response:
            raw = response.read().decode()
            return response.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as error:
        raw = error.read().decode(errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = {"errors": [{"title": "unparsed", "detail": raw[:200]}]}
        return error.code, parsed


def paged(url: str) -> list[dict]:
    items: list[dict] = []
    pages = 0
    while url and pages < 15:
        status, data = call("GET", url)
        if status != 200:
            raise SystemExit(f"목록을 읽지 못했습니다. HTTP {status}")
        items.extend(data.get("data") or [])
        url = (data.get("links") or {}).get("next")
        pages += 1
    return items


def find_bundle(identifier: str) -> dict | None:
    for item in paged("https://api.appstoreconnect.apple.com/v1/bundleIds?limit=200"):
        if (item.get("attributes") or {}).get("identifier") == identifier:
            return item
    return None


def find_app(bundle: str) -> dict | None:
    for item in paged("https://api.appstoreconnect.apple.com/v1/apps?limit=200"):
        if (item.get("attributes") or {}).get("bundleId") == bundle:
            return item
    return None


def ensure_bundle(identifier: str, name: str, platform: str) -> None:
    existing = find_bundle(identifier)
    if existing:
        print(f"BUNDLE_EXISTS {identifier}")
        return
    status, data = call(
        "POST",
        "https://api.appstoreconnect.apple.com/v1/bundleIds",
        {
            "data": {
                "type": "bundleIds",
                "attributes": {
                    "identifier": identifier,
                    "name": name,
                    "platform": platform,
                },
            }
        },
    )
    if status in (200, 201):
        print(f"BUNDLE_CREATED {identifier}")
        return
    errors = data.get("errors") or []
    titles = [f"{e.get('status')}:{e.get('code')}:{e.get('title')}" for e in errors]
    print(f"BUNDLE_FAIL {identifier} HTTP {status} {titles}")
    raise SystemExit(1)


def ensure_app(name: str, bundle: str, sku: str, platform: str) -> None:
    existing = find_app(bundle)
    if existing:
        print(f"APP_EXISTS {bundle} {existing.get('id')}")
        return
    # 앱 생성 API가 계정에 열려 있으면 등록합니다.
    status, data = call(
        "POST",
        "https://api.appstoreconnect.apple.com/v1/apps",
        {
            "data": {
                "type": "apps",
                "attributes": {
                    "name": name,
                    "bundleId": bundle,
                    "sku": sku,
                    "primaryLocale": "ko",
                    "platform": platform,
                },
            }
        },
    )
    if status in (200, 201):
        app_id = (data.get("data") or {}).get("id")
        print(f"APP_CREATED {bundle} {app_id}")
        return
    errors = data.get("errors") or []
    titles = [f"{e.get('status')}:{e.get('code')}:{e.get('title')}" for e in errors]
    print(f"APP_FAIL {bundle} HTTP {status} {titles}")


def main() -> None:
    ensure_bundle(IOS_BUNDLE, "Smart Mix iOS", "IOS")
    ensure_bundle(MAC_BUNDLE, "Smart Mix Mac", "MAC_OS")
    ensure_app(IOS_NAME, IOS_BUNDLE, IOS_SKU, "IOS")
    ensure_app(MAC_NAME, MAC_BUNDLE, MAC_SKU, "MAC_OS")
    ios = find_app(IOS_BUNDLE)
    mac = find_app(MAC_BUNDLE)
    print("IOS_APP", "yes" if ios else "no")
    print("MAC_APP", "yes" if mac else "no")
    if not ios:
        sys.exit(2)


if __name__ == "__main__":
    main()
