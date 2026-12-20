import asyncio
import copy
import json
import logging
import os
import re
import signal
import time
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
)
from fastapi.staticfiles import StaticFiles
from ha_data import (
    check_home_assistant_config,
    fetch_entities_and_devices,
    purge_entities_history,
    repack_database,
    restart_home_assistant,
    stop_self_addon,
)
from pydantic import BaseModel, Field
from uvicorn.config import LOGGING_CONFIG
from yaml_manager import YAMLManager

LOG_FORMAT = "%(asctime)s [%(levelname)s] %(message)s"
LOG_DATE_FORMAT = "%Y-%m-%d %H:%M:%S"

logging.basicConfig(
    level=logging.INFO,
    format=LOG_FORMAT,
    datefmt=LOG_DATE_FORMAT,
)
logger = logging.getLogger("recorder_manager")

IDLE_TIMEOUT_SECONDS = int(os.environ.get("IDLE_TIMEOUT_SECONDS", "600"))
INGRESS_ALLOWED_HOSTS = {"172.30.32.2", "127.0.0.1", "::1"}
LOCALE_CODE_RE = re.compile(r"^[a-zA-Z0-9_-]+$")
STATIC_DIR = Path(__file__).parent / "static"
LOCALES_DIR = STATIC_DIR / "locales"

last_activity_ts = time.monotonic()
_shutdown_in_progress = False
yaml_mgr = YAMLManager()
yaml_lock = asyncio.Lock()
background_tasks: set[asyncio.Task[Any]] = set()


def build_uvicorn_log_config() -> dict[str, Any]:
    log_config = copy.deepcopy(LOGGING_CONFIG)
    log_config["formatters"]["default"]["fmt"] = LOG_FORMAT
    log_config["formatters"]["default"]["datefmt"] = LOG_DATE_FORMAT
    log_config["formatters"]["access"]["fmt"] = (
        '%(asctime)s [%(levelname)s] %(client_addr)s - "%(request_line)s" %(status_code)s'
    )
    log_config["formatters"]["access"]["datefmt"] = LOG_DATE_FORMAT
    return log_config


def touch_activity() -> None:
    global last_activity_ts
    last_activity_ts = time.monotonic()


def _normalize_client_host(host: str) -> str:
    return host.removeprefix("::ffff:")


async def shutdown_addon() -> None:
    global _shutdown_in_progress
    if _shutdown_in_progress:
        return
    _shutdown_in_progress = True
    try:
        await stop_self_addon()
    except Exception:
        _shutdown_in_progress = False
        raise
    await asyncio.sleep(1.5)
    os.kill(os.getpid(), signal.SIGTERM)


async def idle_watchdog_loop() -> None:
    while True:
        await asyncio.sleep(30)
        if time.monotonic() - last_activity_ts > IDLE_TIMEOUT_SECONDS:
            logger.info(
                "Idle timeout (%ss) reached, entering sleep mode.", IDLE_TIMEOUT_SECONDS
            )
            try:
                await shutdown_addon()
            except Exception:
                logger.exception("Failed to stop the app after the idle timeout")


@asynccontextmanager
async def lifespan(app: FastAPI):
    touch_activity()
    logger.info(
        "Recorder GUI Manager started (config dir: %s, idle timeout: %ss)",
        yaml_mgr.config_dir,
        IDLE_TIMEOUT_SECONDS,
    )
    watchdog_task = asyncio.create_task(idle_watchdog_loop())
    try:
        yield
    finally:
        watchdog_task.cancel()
        with suppress(asyncio.CancelledError):
            await watchdog_task
        logger.info("Recorder GUI Manager stopped.")


app = FastAPI(title="Recorder GUI Manager", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.middleware("http")
async def security_and_activity_middleware(request: Request, call_next):
    if os.environ.get("SUPERVISOR_TOKEN") and request.client:
        client_host = _normalize_client_host(request.client.host)
        if client_host not in INGRESS_ALLOWED_HOSTS:
            logger.warning("Blocked non-ingress request from %s", request.client.host)
            return JSONResponse(
                status_code=403,
                content={"detail": "Access restricted to Home Assistant Ingress"},
            )

    touch_activity()
    return await call_next(request)


@app.exception_handler(ValueError)
async def value_error_handler(request: Request, exc: ValueError):
    logger.warning(
        "Validation/config error on %s %s: %s", request.method, request.url.path, exc
    )
    return JSONResponse(status_code=400, content={"detail": str(exc)})


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={"detail": f"{type(exc).__name__}: {exc}"},
    )


class SaveConfigRequest(BaseModel):
    config: dict[str, Any]


class PurgeRequest(BaseModel):
    entity_ids: list[str]
    keep_days: int = Field(default=0, ge=0, le=3650)


class RestoreBackupRequest(BaseModel):
    filename: str


@app.get("/")
async def index():
    index_path = STATIC_DIR / "index.html"
    if not index_path.exists():
        logger.error("index.html not found at %s", index_path)
        return HTMLResponse(
            status_code=500,
            content="<h2>Missing index.html</h2><p>Expected at <code>static/index.html</code>.</p>",
        )
    return FileResponse(index_path, headers={"Cache-Control": "no-cache"})


@app.get("/api/locales")
async def list_locales():
    available: list[dict[str, str]] = []
    if LOCALES_DIR.exists():
        for path in sorted(LOCALES_DIR.glob("*.json")):
            code = path.stem
            label = code.upper()
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict) and data.get("_langName"):
                    label = str(data["_langName"])
            except Exception as exc:
                logger.warning("Failed to parse locale file %s: %s", path.name, exc)
            available.append({"code": code, "name": label})

    priority = {"en": 0, "hu": 1}
    available.sort(
        key=lambda item: (priority.get(item["code"], 99), item["name"].lower())
    )
    return {"locales": available}


@app.get("/locales/{lang_code}.json")
async def get_locale_file(lang_code: str):
    if not LOCALE_CODE_RE.match(lang_code):
        raise HTTPException(status_code=400, detail="Invalid locale code")
    file_path = LOCALES_DIR / f"{lang_code}.json"
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Locale file not found")
    return FileResponse(file_path, media_type="application/json")


@app.get("/api/heartbeat")
async def heartbeat():
    return {"status": "alive", "idle_timeout_sec": IDLE_TIMEOUT_SECONDS}


@app.get("/api/state")
async def get_state():
    async with yaml_lock:
        scan = await asyncio.to_thread(yaml_mgr.scan_main_config)
        managed_cfg = await asyncio.to_thread(yaml_mgr.load_managed_config)
        install_mode = await asyncio.to_thread(yaml_mgr.get_install_mode)
        yaml_preview = yaml_mgr.render_clean_yaml(managed_cfg)

    ha_info = await fetch_entities_and_devices(db_url=managed_cfg.get("db_url"))

    return {
        "first_run_required": not scan["has_managed_include"],
        "has_managed_include": scan["has_managed_include"],
        "drift_detected": len(scan["foreign_blocks"]) > 0,
        "foreign_blocks": scan["foreign_blocks"],
        "config": managed_cfg,
        "yaml_preview": yaml_preview,
        "entities": ha_info["entities"],
        "domains": ha_info["domains"],
        "db_stats": ha_info["db_stats"],
        "install_mode": install_mode,
    }


@app.post("/api/initialize")
async def initialize_setup():
    async with yaml_lock:
        res = await asyncio.to_thread(
            yaml_mgr.initialize_or_migrate,
            migrate_foreign=True,
            is_first_run=True,
        )
    logger.info(
        "Initial setup completed (migrated blocks: %s)", res.get("migrated_blocks", 0)
    )
    return {"ok": True, **res}


@app.post("/api/initialize-manual")
async def initialize_manual():
    async with yaml_lock:
        res = await asyncio.to_thread(yaml_mgr.create_managed_only)
    logger.info("Manual mode initialized (configuration.yaml untouched)")
    return {"ok": True, **res}


@app.post("/api/migrate-drift")
async def migrate_drift():
    async with yaml_lock:
        res = await asyncio.to_thread(
            yaml_mgr.initialize_or_migrate,
            migrate_foreign=True,
            is_first_run=False,
        )
    logger.info(
        "Configuration drift migrated (blocks: %s)", res.get("migrated_blocks", 0)
    )
    return {"ok": True, **res}


@app.post("/api/save")
async def save_config(payload: SaveConfigRequest):
    async with yaml_lock:
        res = await asyncio.to_thread(yaml_mgr.save_managed_config, payload.config)
    logger.info("Saved recorder_manager.yaml")
    return {"ok": True, **res}


@app.post("/api/revert")
async def revert_config():
    async with yaml_lock:
        res = await asyncio.to_thread(yaml_mgr.revert_configuration)
    logger.info(
        "Reverted configuration.yaml (uncommented lines: %s)",
        res.get("uncommented_lines", 0),
    )
    return {"ok": True, **res}


@app.post("/api/purge")
async def purge_history(payload: PurgeRequest):
    res = await purge_entities_history(payload.entity_ids, payload.keep_days)
    logger.info(
        "Purge requested for %s entities (keep_days=%s)",
        res["purged_count"],
        res["keep_days"],
    )
    return {"ok": True, **res}


@app.post("/api/repack")
async def repack_db():
    res = await repack_database()
    logger.info("Database repack requested")
    return {"ok": True, **res}


@app.get("/api/backups")
async def list_backups():
    async with yaml_lock:
        backups = await asyncio.to_thread(yaml_mgr.list_backups)
    return {"backups": backups}


@app.post("/api/backups/create")
async def create_backup():
    async with yaml_lock:
        res = await asyncio.to_thread(yaml_mgr.create_manual_backup)
    logger.info("Created manual backup: %s", res["filename"])
    return {"ok": True, **res}


@app.post("/api/backups/restore")
async def restore_backup(payload: RestoreBackupRequest):
    async with yaml_lock:
        res = await asyncio.to_thread(yaml_mgr.restore_backup, payload.filename)
    logger.info("Restored backup: %s", res["restored"])
    return {"ok": True, **res}


@app.get("/api/export")
async def export_yaml():
    async with yaml_lock:
        cfg = await asyncio.to_thread(yaml_mgr.load_managed_config)
        content = yaml_mgr.render_clean_yaml(cfg)
    return PlainTextResponse(
        content=content,
        media_type="application/x-yaml",
        headers={"Content-Disposition": 'attachment; filename="recorder_manager.yaml"'},
    )


@app.post("/api/import")
async def import_yaml(request: Request):
    raw = await request.body()
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("Uploaded file must be UTF-8 encoded YAML") from exc
    async with yaml_lock:
        res = await asyncio.to_thread(yaml_mgr.import_managed_yaml, text)
    logger.info("Imported recorder_manager.yaml")
    return {"ok": True, **res}


@app.post("/api/restart-ha")
async def restart_ha():
    logger.info("Validating Home Assistant configuration before restart")
    check_res = await check_home_assistant_config()
    if not check_res["valid"]:
        logger.warning(
            "Home Assistant configuration check failed: %s", check_res["message"]
        )
        return JSONResponse(
            status_code=400,
            content={
                "ok": False,
                "config_invalid": True,
                "detail": check_res["message"],
            },
        )

    logger.info("Configuration valid; requesting Home Assistant restart")
    await restart_home_assistant()
    return {"ok": True}


@app.post("/api/stop-addon")
async def stop_addon():
    logger.info("Manual sleep mode requested")
    task = asyncio.create_task(_delayed_stop())
    background_tasks.add(task)
    task.add_done_callback(background_tasks.discard)
    return {"ok": True, "message": "App entering sleep mode..."}


async def _delayed_stop() -> None:
    await asyncio.sleep(0.5)
    try:
        await shutdown_addon()
    except Exception:
        logger.exception("Failed to stop the app")


if __name__ == "__main__":
    uvicorn.run(
        app,
        host="0.0.0.0",
        port=8099,
        log_level="info",
        log_config=build_uvicorn_log_config(),
    )
