"""Boot the bundled scheduler on loopback with no accounts or user data."""
import argparse
import http.client
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time


def health_ready(port, pid, config):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
    try:
        conn.request("GET", "/health")
        response = conn.getresponse()
        if response.status != 200:
            return False
        health = json.loads(response.read())
        jobs = {job["id"] for job in health["jobs"]}
        return (health["status"] == "ok" and health["process_id"] == pid
                and Path(health["config_path"]).samefile(config)
                and {"daily_reschedule", "config_reload"} <= jobs)
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def check_scheduler(executable, *, timeout=20):
    executable = Path(executable).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="scheduler-smoke-") as folder:
        root = Path(folder)
        config = root / "accounts.yaml"
        config.write_text("accounts: []\nscheduler:\n  fires_per_day: 0\n", encoding="utf-8")
        log = root / "scheduler.log"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        env = {k: v for k, v in os.environ.items() if not k.startswith("AM_")}
        args = [str(executable), "scheduler", "--config", str(config), "--data-dir", str(root),
                "--host", "127.0.0.1", "--port", str(port)]
        with log.open("wb") as output:
            proc = subprocess.Popen(args, cwd=executable.parent, env=env, stdout=output, stderr=subprocess.STDOUT)
            try:
                deadline = time.monotonic() + timeout
                while proc.poll() is None and time.monotonic() < deadline:
                    if health_ready(port, proc.pid, config):
                        print("scheduler /health OK (cron, interval)")
                        return
                    time.sleep(0.2)
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
        raise RuntimeError("scheduler /health failed:\n" + log.read_text(encoding="utf-8", errors="replace")[-3000:])


def check_upgrade(executable):
    """Simulate a stale dist-info directory without changing the build output."""
    executable = Path(executable).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="scheduler-upgrade-") as folder:
        runtime = Path(folder) / "星域" / "runtime"
        shutil.copytree(executable.parent, runtime,
                        ignore=shutil.ignore_patterns("apscheduler-*.dist-info", "APScheduler-*.dist-info"))
        (runtime / "_internal" / "apscheduler-3.10.0.dist-info").mkdir()
        check_scheduler(runtime / executable.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("executable")
    executable = parser.parse_args().executable
    check_scheduler(executable)
    check_upgrade(executable)
