# -*- mode: python ; coding: utf-8 -*-

from importlib.metadata import distribution
from pathlib import Path
from zipfile import ZipFile
from PyInstaller.utils.hooks import collect_submodules
import patchright

ROOT = Path(SPECPATH).resolve().parents[1]
SRC = ROOT / "src"
PATCHRIGHT_DIR = Path(patchright.__file__).resolve().parent
PATCHRIGHT_DRIVER_DIR = PATCHRIGHT_DIR / "driver"
PATCHRIGHT_DATAS = []
if PATCHRIGHT_DRIVER_DIR.exists():
    PATCHRIGHT_DATAS.append((str(PATCHRIGHT_DRIVER_DIR), "patchright/driver"))

# A Windows upgrade can leave an empty, older *.dist-info directory next to
# the new one. Keep the matching version and trigger registry in one file
# whose name stays constant across upgrades.
scheduler_dist = distribution("APScheduler")
if not scheduler_dist.version:
    raise RuntimeError("APScheduler build metadata has no Version")
scheduler_metadata = Path(workpath) / "scheduler-metadata.zip"
with ZipFile(scheduler_metadata, "w") as archive:
    for filename in ("METADATA", "entry_points.txt"):
        content = scheduler_dist.read_text(filename)
        if not content:
            raise RuntimeError(f"APScheduler build metadata missing {filename}")
        archive.writestr(f"apscheduler-{scheduler_dist.version}.dist-info/{filename}", content)

LOCAL_HIDDENIMPORTS = [
    "actions",
    "ai_comment",
    "assistant_events",
    "bitbrowser",
    "gmail_setup",
    "human_mouse",
    "ixbrowser",
    "main",
    "notify",
    "patchright_runtime",
    "platform_config",
    "profile_activity",
    "profile_stats",
    "runtime_config",
    "scheduler",
    "stats",
    "sync_accounts_config",
    "target_engage",
    "test_comment",
    "test_like",
]

a = Analysis(
    [str(SRC / "runtime_cli.py")],
    pathex=[str(SRC)],
    binaries=[],
    datas=PATCHRIGHT_DATAS + [(str(scheduler_metadata), ".")],
    hiddenimports=LOCAL_HIDDENIMPORTS
    + collect_submodules("core")
    + collect_submodules("platforms")
    + collect_submodules("patchright")
    + [
        "apscheduler.schedulers.asyncio",
        "apscheduler.triggers.cron",
        "apscheduler.triggers.date",
        "apscheduler.triggers.interval",
        "fastapi",
        "patchright.sync_api",
        "ixbrowser_local_api",
        "requests",
        "uvicorn",
        "yaml",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "desktop",
        "docs",
        "tests",
    ],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="account-matrix-runtime",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name="account-matrix-runtime",
)
