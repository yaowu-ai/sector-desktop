"""Regression checks for Patchright runtime cleanup."""
from __future__ import annotations

import gc
import sys
import unittest
import warnings
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

import patchright_runtime
from patchright_runtime import stop_sync_playwright


class PatchrightCompatibilityChecks(unittest.TestCase):
    def test_driver_patch_works_before_or_after_sync_api_import(self):
        for suffix in (None, "_transport", "transport"):
            with self.subTest(transport=suffix):
                driver = ModuleType("patchright._impl._driver")
                driver.get_driver_env = lambda: {"_PYI_TEST": "remove", "KEEP": "ok"}
                driver.compute_driver_executable = lambda: ("node", "cli.js")
                impl = ModuleType("patchright._impl")
                impl._driver = driver
                modules = {"patchright._impl": impl, driver.__name__: driver}
                if suffix:
                    consumer = ModuleType(f"patchright._impl.{suffix}")
                    consumer.get_driver_env = driver.get_driver_env
                    consumer.compute_driver_executable = driver.compute_driver_executable
                    modules[consumer.__name__] = consumer
                with patch.dict(sys.modules, modules):
                    for name in ("_transport", "transport"):
                        if name != suffix:
                            sys.modules.pop(f"patchright._impl.{name}", None)
                    patchright_runtime._patch_patchright_driver_env()
                    configured = driver.compute_driver_executable
                    patchright_runtime._patch_patchright_driver_env()
                    self.assertIs(driver.compute_driver_executable, configured)
                    self.assertEqual(driver.get_driver_env(), {"KEEP": "ok"})
                    self.assertEqual(configured(), ("node", "cli.js"))
                    if suffix:
                        self.assertIs(consumer.get_driver_env, driver.get_driver_env)
                        self.assertIs(consumer.compute_driver_executable, configured)

    def test_missing_chromium_cdp_is_a_failed_startup(self):
        manager = FakeManager(loop_closed=False)
        with patch.object(patchright_runtime, "start_sync_playwright",
                          return_value=(manager, SimpleNamespace(chromium=None))):
            self.assertEqual(patchright_runtime.patchright_startup_check()["status"], "error")
        self.assertEqual(manager.exit_calls, 1)


class FakeLoop:
    def __init__(self, closed: bool):
        self.closed = closed

    def is_closed(self) -> bool:
        return self.closed


class FakeStream:
    def __init__(self):
        self.closed = False

    def close(self) -> None:
        self.closed = True


class FakeProcess:
    def __init__(self):
        self.returncode = None
        self.terminated = False
        self.killed = False
        self.stdin = FakeStream()
        self.stdout = FakeStream()
        self.stderr = FakeStream()

    def poll(self):
        return self.returncode

    def terminate(self) -> None:
        self.terminated = True

    def kill(self) -> None:
        self.killed = True
        self.returncode = -9

    def wait(self, timeout: int | None = None) -> int:
        self.returncode = 0
        return self.returncode


class FakeTransport:
    def __init__(self, process: FakeProcess):
        self._proc = process
        self._stopped = False


class FakeConnection:
    def __init__(self, process: FakeProcess):
        self._transport = FakeTransport(process)


class PipeTransport:
    async def wait_until_stopped(self) -> None:
        return None


class FakeManager:
    def __init__(self, *, loop_closed: bool, exit_error: Exception | None = None):
        self._loop = FakeLoop(loop_closed)
        self.process = FakeProcess()
        self._connection = FakeConnection(self.process)
        self._exit_was_called = False
        self.exit_error = exit_error
        self.exit_calls = 0

    def __exit__(self) -> None:
        self.exit_calls += 1
        if self.exit_error is not None:
            PipeTransport().wait_until_stopped()
            raise self.exit_error
        self._exit_was_called = True


class PatchrightRuntimeCleanupChecks(unittest.TestCase):
    def test_normal_exit_remains_unchanged(self) -> None:
        manager = FakeManager(loop_closed=False)

        self.assertIsNone(stop_sync_playwright(manager))
        self.assertEqual(manager.exit_calls, 1)
        self.assertFalse(manager.process.terminated)

    def test_closed_loop_forces_driver_cleanup_without_calling_exit(self) -> None:
        manager = FakeManager(loop_closed=True)

        detail = stop_sync_playwright(manager)

        self.assertIn("event loop was already closed", detail or "")
        self.assertEqual(manager.exit_calls, 0)
        self.assertTrue(manager.process.terminated)
        self.assertTrue(manager.process.stdin.closed)
        self.assertTrue(manager.process.stdout.closed)
        self.assertTrue(manager.process.stderr.closed)

    def test_failed_exit_suppresses_unawaited_transport_warning(self) -> None:
        manager = FakeManager(loop_closed=False, exit_error=RuntimeError("loop stopped"))

        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            detail = stop_sync_playwright(manager)
            gc.collect()

        self.assertIn("RuntimeError: loop stopped", detail or "")
        self.assertTrue(manager.process.terminated)
        self.assertFalse(
            any("PipeTransport.wait_until_stopped" in str(item.message) for item in caught)
        )


if __name__ == "__main__":
    unittest.main()
