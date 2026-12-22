import asyncio
import json
import logging
import os
import sqlite3
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from yaml_manager import YAMLManager, resolve_config_dir

logger = logging.getLogger("recorder_manager")

SUPERVISOR_URL = "http://supervisor"
NO_DEVICE_ID = "__no_device__"
DEFAULT_DB_FILENAME = "home-assistant_v2.db"
ESTIMATED_STATE_ROW_BYTES = 150


def _supervisor_request(
    path: str,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    timeout: float = 30.0,
) -> tuple[int, dict[str, Any]]:
    token = os.environ.get("SUPERVISOR_TOKEN", "")
    if not token:
        return 503, {"message": "SUPERVISOR_TOKEN is not available"}

    url = f"{SUPERVISOR_URL}{path}"
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            parsed = json.loads(raw) if raw.strip() else {}
            return resp.status, parsed if isinstance(parsed, dict) else {"data": parsed}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            parsed = {"message": raw or str(exc)}
        return exc.code, parsed if isinstance(parsed, dict) else {
            "message": str(parsed)
        }
    except Exception as exc:
        logger.warning("Supervisor request failed (%s %s): %s", method, path, exc)
        return 502, {"message": str(exc)}


def _read_json_file(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("Failed to read %s: %s", path, exc)
        return {}


def _fetch_live_states_sync() -> dict[str, dict[str, Any]] | None:
    """Returns live HA entity states, or None if Home Assistant Core API is unreachable."""
    token = os.environ.get("SUPERVISOR_TOKEN", "")
    if not token:
        return None
    req = urllib.request.Request(
        f"{SUPERVISOR_URL}/core/api/states",
        headers={"Authorization": f"Bearer {token}"},
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=15.0) as resp:
            items = json.loads(resp.read().decode("utf-8"))
            if not isinstance(items, list):
                return None
            return {
                item["entity_id"]: item
                for item in items
                if isinstance(item, dict) and item.get("entity_id")
            }
    except Exception as exc:
        logger.warning("Failed to fetch live states: %s", exc)
        return None


def _resolve_sqlite_db_path(base_dir: Path, db_url: str | None = None) -> Path:
    """Resolves custom local SQLite db_url if configured, otherwise defaults to home-assistant_v2.db."""
    default_path = base_dir / DEFAULT_DB_FILENAME
    try:
        raw_url = db_url
        if raw_url is None:
            cfg = YAMLManager(str(base_dir)).load_managed_config()
            raw_url = cfg.get("db_url")
        cleaned_url = str(raw_url or "").strip()
        if cleaned_url.startswith("sqlite:///"):
            raw_path = cleaned_url[len("sqlite:///") :].split("?", 1)[0]
            if raw_path and raw_path != ":memory:":
                candidate = (
                    Path(raw_path)
                    if raw_path.startswith("/")
                    else (base_dir / raw_path)
                )
                if candidate.exists():
                    return candidate
    except Exception as exc:
        logger.debug("Falling back to default SQLite path: %s", exc)
    return default_path


def _query_modern_schema(
    cur: sqlite3.Cursor, has_state_attributes: bool
) -> list[tuple[str, int, float, float | None, float | None]]:
    if has_state_attributes:
        cur.execute(
            """
            WITH raw_counts AS (
                SELECT
                    metadata_id,
                    attributes_id,
                    COUNT(*) AS cnt,
                    MAX(last_updated_ts) AS last_ts,
                    MIN(last_updated_ts) AS first_ts
                FROM states
                GROUP BY metadata_id, attributes_id
            ),
            entity_totals AS (
                SELECT
                    metadata_id,
                    SUM(cnt) AS record_count,
                    MAX(last_ts) AS last_updated_ts,
                    MIN(first_ts) AS first_updated_ts
                FROM raw_counts
                GROUP BY metadata_id
            ),
            attr_totals AS (
                SELECT attributes_id, SUM(cnt) AS total_cnt
                FROM raw_counts
                WHERE attributes_id IS NOT NULL
                GROUP BY attributes_id
            ),
            entity_attr_bytes AS (
                SELECT
                    rc.metadata_id,
                    SUM((COALESCE(LENGTH(sa.shared_attrs), 0) * 1.0 * rc.cnt) / MAX(at.total_cnt, 1)) AS attr_bytes
                FROM raw_counts rc
                JOIN attr_totals at ON rc.attributes_id = at.attributes_id
                LEFT JOIN state_attributes sa ON rc.attributes_id = sa.attributes_id
                WHERE rc.attributes_id IS NOT NULL
                GROUP BY rc.metadata_id
            )
            SELECT
                sm.entity_id,
                et.record_count,
                COALESCE(eab.attr_bytes, 0.0) AS attr_bytes,
                et.last_updated_ts,
                et.first_updated_ts
            FROM entity_totals et
            JOIN states_meta sm ON et.metadata_id = sm.metadata_id
            LEFT JOIN entity_attr_bytes eab ON et.metadata_id = eab.metadata_id
            """
        )
    else:
        cur.execute(
            """
            SELECT
                sm.entity_id,
                et.record_count,
                0.0 AS attr_bytes,
                et.last_updated_ts,
                et.first_updated_ts
            FROM (
                SELECT
                    metadata_id,
                    COUNT(*) AS record_count,
                    MAX(last_updated_ts) AS last_updated_ts,
                    MIN(last_updated_ts) AS first_updated_ts
                FROM states
                GROUP BY metadata_id
            ) et
            JOIN states_meta sm ON et.metadata_id = sm.metadata_id
            """
        )
    return cur.fetchall()


def _query_legacy_schema(
    cur: sqlite3.Cursor,
) -> list[tuple[str, int, float, str | None, str | None]]:
    cur.execute(
        """
        SELECT
            entity_id,
            COUNT(*) AS cnt,
            SUM(COALESCE(LENGTH(attributes), 0)) AS attr_bytes,
            MAX(last_updated),
            MIN(last_updated)
        FROM states
        GROUP BY entity_id
        """
    )
    return cur.fetchall()


def _read_sqlite_stats_sync(
    config_dir: Path | None = None,
    db_url: str | None = None,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    base_dir = config_dir or resolve_config_dir()
    db_path = _resolve_sqlite_db_path(base_dir, db_url=db_url)
    wal_path = Path(f"{db_path}-wal")

    db_file_bytes = db_path.stat().st_size if db_path.exists() else 0
    wal_file_bytes = wal_path.stat().st_size if wal_path.exists() else 0
    total_file_bytes = db_file_bytes + wal_file_bytes

    db_stats: dict[str, Any] = {
        "db_file_mb": round(db_file_bytes / (1024 * 1024), 1),
        "wal_size_mb": round(wal_file_bytes / (1024 * 1024), 1),
        "db_size_mb": round(total_file_bytes / (1024 * 1024), 1),
        "reclaimable_mb": 0.0,
        "total_records": 0,
    }
    entity_stats: dict[str, dict[str, Any]] = {}

    if not db_path.exists():
        return db_stats, entity_stats

    uri = f"file:{urllib.parse.quote(db_path.as_posix())}?mode=ro"
    conn: sqlite3.Connection | None = None
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=5.0)
        cur = conn.cursor()
        cur.execute("PRAGMA temp_store = MEMORY")
        cur.execute("PRAGMA query_only = ON")
        cur.execute("PRAGMA page_size")
        page_size = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("PRAGMA freelist_count")
        freelist_count = int((cur.fetchone() or [0])[0] or 0)
        db_stats["reclaimable_mb"] = round(
            (page_size * freelist_count) / (1024 * 1024), 1
        )

        cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
        tables = {row[0] for row in cur.fetchall()}

        if "states" not in tables:
            return db_stats, entity_stats

        rows = (
            _query_modern_schema(cur, "state_attributes" in tables)
            if "states_meta" in tables
            else _query_legacy_schema(cur)
        )

        for eid, cnt, attr_bytes, last_ts, first_ts in rows:
            if eid:
                count = int(cnt or 0)
                db_stats["total_records"] += count
                entity_stats[eid] = {
                    "record_count": count,
                    "disk_bytes": int(
                        count * ESTIMATED_STATE_ROW_BYTES + round(attr_bytes or 0.0)
                    ),
                    "last_updated_ts": last_ts,
                    "first_updated_ts": first_ts,
                }
    except Exception as exc:
        logger.exception("Failed to read SQLite database at %s", db_path)
        raise RuntimeError(f"Unable to read SQLite database at {db_path}") from exc
    finally:
        if conn is not None:
            conn.close()

    return db_stats, entity_stats


def _load_devices_map(base_dir: Path) -> dict[str, dict[str, str]]:
    dev_reg = _read_json_file(base_dir / ".storage" / "core.device_registry")
    devices_map: dict[str, dict[str, str]] = {}
    for dev in dev_reg.get("data", {}).get("devices", []):
        did = dev.get("id")
        if not did:
            continue
        name = dev.get("name_by_user") or dev.get("name") or did
        manufacturer = dev.get("manufacturer") or ""
        model = dev.get("model") or ""
        meta = " ".join(part for part in (manufacturer, model) if part).strip()
        devices_map[did] = {"name": str(name), "meta": meta}
    return devices_map


def _load_entity_registry_map(base_dir: Path) -> dict[str, dict[str, Any]]:
    ent_reg = _read_json_file(base_dir / ".storage" / "core.entity_registry")
    return {
        ent["entity_id"]: ent
        for ent in ent_reg.get("data", {}).get("entities", [])
        if isinstance(ent, dict) and ent.get("entity_id")
    }


def _resolve_friendly_name(
    eid: str,
    reg_entry: dict[str, Any] | None,
    state_entry: dict[str, Any] | None,
    device_id: str,
    device_name: str,
) -> str:
    if state_entry and isinstance(state_entry.get("attributes"), dict):
        fn = state_entry["attributes"].get("friendly_name")
        if fn:
            return str(fn)

    if reg_entry:
        custom_name = reg_entry.get("name")
        if custom_name:
            return str(custom_name)
        orig_name = reg_entry.get("original_name")
        if orig_name:
            orig_str = str(orig_name)
            if (
                reg_entry.get("has_entity_name")
                and device_id != NO_DEVICE_ID
                and not orig_str.lower().startswith(device_name.lower())
            ):
                return f"{device_name} {orig_str}"
            return orig_str

    return eid


def _collect_all_sync(
    config_dir: Path | None = None, db_url: str | None = None
) -> dict[str, Any]:
    base_dir = config_dir or resolve_config_dir()
    devices_map = _load_devices_map(base_dir)
    registry_map = _load_entity_registry_map(base_dir)
    live_states_raw = _fetch_live_states_sync()
    live_states_available = live_states_raw is not None
    live_states = live_states_raw or {}
    db_stats, sqlite_entities = _read_sqlite_stats_sync(base_dir, db_url=db_url)

    all_entity_ids = (
        set(registry_map.keys()) | set(live_states.keys()) | set(sqlite_entities.keys())
    )
    entities_out: list[dict[str, Any]] = []
    domains_set: set[str] = set()

    for eid in sorted(all_entity_ids):
        domain = eid.split(".", 1)[0] if "." in eid else "unknown"
        domains_set.add(domain)

        reg_entry = registry_map.get(eid)
        state_entry = live_states.get(eid)
        db_entry = sqlite_entities.get(
            eid,
            {
                "record_count": 0,
                "disk_bytes": 0,
                "last_updated_ts": None,
                "first_updated_ts": None,
            },
        )
        is_orphaned = (
            live_states_available and reg_entry is None and state_entry is None
        )
        is_disabled = bool(reg_entry is not None and reg_entry.get("disabled_by"))
        is_unavailable = bool(
            not is_disabled
            and state_entry is not None
            and str(state_entry.get("state", "")).lower() == "unavailable"
        )

        raw_device_id = reg_entry.get("device_id") if reg_entry else None
        if raw_device_id and raw_device_id in devices_map:
            device_id = raw_device_id
            device_name = devices_map[raw_device_id]["name"]
            device_meta = devices_map[raw_device_id]["meta"]
        else:
            device_id = NO_DEVICE_ID
            device_name = "Entities without device"
            device_meta = ""

        friendly_name = _resolve_friendly_name(
            eid, reg_entry, state_entry, device_id, device_name
        )

        entities_out.append(
            {
                "entity_id": eid,
                "domain": domain,
                "friendly_name": friendly_name,
                "device_id": device_id,
                "device_name": device_name,
                "device_meta": device_meta,
                "record_count": db_entry["record_count"],
                "disk_bytes": db_entry["disk_bytes"],
                "last_updated_ts": db_entry["last_updated_ts"],
                "first_updated_ts": db_entry["first_updated_ts"],
                "is_orphaned": is_orphaned,
                "is_disabled": is_disabled,
                "is_unavailable": is_unavailable,
            }
        )

    return {
        "entities": entities_out,
        "domains": sorted(domains_set),
        "db_stats": db_stats,
    }


async def fetch_entities_and_devices(db_url: str | None = None) -> dict[str, Any]:
    return await asyncio.to_thread(_collect_all_sync, None, db_url)


async def purge_entities_history(
    entity_ids: list[str], keep_days: int = 0
) -> dict[str, Any]:
    clean_ids = sorted({str(eid).strip() for eid in entity_ids if str(eid).strip()})
    if not clean_ids:
        raise ValueError("No entities selected for purge")
    days = max(0, int(keep_days))
    status, data = await asyncio.to_thread(
        _supervisor_request,
        "/core/api/services/recorder/purge_entities",
        "POST",
        {"entity_id": clean_ids, "keep_days": days},
        60.0,
    )
    if status >= 400:
        raise RuntimeError(data.get("message") or f"Purge request failed ({status})")
    return {"purged_count": len(clean_ids), "keep_days": days}


async def repack_database() -> dict[str, Any]:
    status, data = await asyncio.to_thread(
        _supervisor_request,
        "/core/api/services/recorder/purge",
        "POST",
        {"repack": True},
        60.0,
    )
    if status >= 400:
        raise RuntimeError(data.get("message") or f"Repack request failed ({status})")
    return {"repack": True}


async def check_home_assistant_config() -> dict[str, Any]:
    status, data = await asyncio.to_thread(
        _supervisor_request,
        "/core/api/config/core/check_config",
        "POST",
        {},
        60.0,
    )
    if status == 200:
        result = data.get("result")
        if result == "valid":
            return {"valid": True, "message": ""}
        if result == "invalid":
            errors = data.get("errors")
            msg = (
                "\n".join(str(e) for e in errors)
                if isinstance(errors, list)
                else str(errors or "Invalid Home Assistant configuration")
            )
            return {"valid": False, "message": msg}
        message = (
            data.get("message")
            or data.get("errors")
            or (f"Unexpected configuration check result: {result!r}")
        )
        return {"valid": False, "message": str(message)}

    if status in (401, 403):
        message = f"Home Assistant configuration check was denied ({status}); restart aborted."
        logger.warning(message)
        return {"valid": False, "message": message}

    msg = data.get("message") or data.get("errors") or f"Config check failed ({status})"
    return {"valid": False, "message": str(msg)}


async def restart_home_assistant() -> None:
    status, data = await asyncio.to_thread(
        _supervisor_request,
        "/core/api/services/homeassistant/restart",
        "POST",
        {},
        30.0,
    )
    if status >= 400:
        raise RuntimeError(data.get("message") or f"Restart request failed ({status})")


async def stop_self_addon() -> None:
    status, data = await asyncio.to_thread(
        _supervisor_request,
        "/addons/self/stop",
        "POST",
        {},
        15.0,
    )
    if status >= 400:
        raise RuntimeError(
            data.get("message") or f"Addon stop request failed ({status})"
        )
