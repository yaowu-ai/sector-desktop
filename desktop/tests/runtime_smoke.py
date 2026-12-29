import json
import subprocess
import sys
import tempfile
import yaml
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
TEMPLATE_CONFIG = ROOT / "desktop" / "src-tauri" / "resources" / "templates" / "config" / "accounts.yaml"


def run_cli(*args):
    return subprocess.run(
        [sys.executable, str(ROOT / "src" / "runtime_cli.py"), *args],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=True,
    )


def test_version_json():
    result = run_cli("version", "--json")
    payload = json.loads(result.stdout)
    assert payload["runtimeVersion"]
    assert payload["schemaVersion"] == 1
    assert {"run", "scheduler", "gmail", "diagnostic", "profile-stats", "version"}.issubset(
        set(payload["supportedCommands"])
    )


def test_profile_stats_json():
    result = run_cli("profile-stats", "--json")
    payload = json.loads(result.stdout)
    assert payload["status"] == "ok"
    assert payload["collector"]["module"] == "profile_stats"
    assert payload["collector"]["entry"] == "collect_profile_snapshot"


def test_diagnostic_json_with_template_config():
    data_dir = ROOT / "desktop" / "tests" / "runtime-smoke-output" / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    result = run_cli(
        "diagnostic",
        "--json",
        "--config",
        str(TEMPLATE_CONFIG),
        "--data-dir",
        str(data_dir),
    )
    payload = json.loads(result.stdout)
    assert payload["status"] == "ok"
    # The shipped template intentionally starts without customer accounts.
    template = yaml.safe_load(TEMPLATE_CONFIG.read_text(encoding="utf-8-sig"))
    assert payload["accounts"]["total"] == len(template["accounts"]) == 0
    assert payload["checks"]
    with tempfile.TemporaryDirectory() as folder:
        fixture = Path(folder) / "accounts.yaml"
        for name in ("comments.txt", "comments_brand.txt"):
            (fixture.parent / name).write_bytes((TEMPLATE_CONFIG.parent / name).read_bytes())
        template["accounts"] = [{"platform": "tiktok", "id": "offline", "enabled": False}]
        fixture.write_text(yaml.safe_dump(template), encoding="utf-8")
        populated = run_cli("diagnostic", "--json", "--config", str(fixture), "--data-dir", str(data_dir))
        populated_payload = json.loads(populated.stdout)
        assert populated_payload["status"] == "ok" and populated_payload["accounts"]["total"] == 1


def test_pyinstaller_spec_exists():
    spec = ROOT / "runtime" / "pyinstaller" / "account-matrix-runtime.spec"
    assert spec.is_file()


def main():
    test_version_json()
    test_profile_stats_json()
    test_diagnostic_json_with_template_config()
    test_pyinstaller_spec_exists()
    print("runtime smoke ok")


if __name__ == "__main__":
    main()
