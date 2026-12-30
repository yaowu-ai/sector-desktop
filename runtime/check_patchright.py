"""Exercise the bundled Node driver and Python sync API without opening a browser."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile


def check_patchright(executable):
    executable = Path(executable).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="patchright-smoke-") as folder:
        root = Path(folder)
        config = root / "accounts.yaml"
        config.write_text("accounts: []\n", encoding="utf-8")
        for name in ("comments.txt", "comments_brand.txt"):
            (root / name).touch()
        # Never let an external Node installation mask missing bundled files.
        env = {k: v for k, v in os.environ.items()
               if not k.startswith("AM_") and k != "PLAYWRIGHT_NODEJS_PATH"}
        run = subprocess.run(
            [str(executable), "diagnostic", "--json", "--config", str(config), "--data-dir", str(root)],
            cwd=executable.parent, env=env, capture_output=True, text=True, encoding="utf-8",
            errors="replace", timeout=45,
        )
    try:
        checks = {item["name"]: item for item in json.loads(run.stdout)["checks"]}
    except (ValueError, KeyError, TypeError) as exc:
        raise RuntimeError(f"Invalid runtime diagnostic response: {run.stderr[-1500:]}") from exc
    for name in ("patchrightDriver", "patchrightStartup"):
        check = checks.get(name, {})
        if check.get("status") != "ok":
            raise RuntimeError(f"{name} failed: {check.get('detail', 'check missing')}")
    if run.returncode:
        failures = [item for item in checks.values() if item.get("status") == "error"]
        raise RuntimeError(f"Runtime diagnostic exited with {run.returncode}: {failures}")
    print("Patchright driver and Chromium sync API OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("executable")
    check_patchright(parser.parse_args().executable)
