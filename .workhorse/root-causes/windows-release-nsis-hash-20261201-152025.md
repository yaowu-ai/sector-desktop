# Root Cause Report

## Machine Handoff

```json
{
  "schema_version": 1,
  "kind": "root-cause-report",
  "producer": "root-cause-analysis",
  "report_id": "windows-release-nsis-hash-20261201-152025",
  "created_at": "2026-12-01T15:20:25+08:00",
  "status": "PARTIAL_EVIDENCE",
  "source_context": {
    "analysis_class": "non-trivial",
    "trivial_basis": null,
    "investigation_boundary": "Windows NSIS download/hash failure in run 46591954585 attempt 1; read-only local configuration, public GitHub metadata, pinned Tauri source. No product or workflow mutation.",
    "repository_root": "E:/YAOWU/yangHao/account-matrix",
    "code_revision": "local 57ccff7f709d540ca424d090bc32168c4f59d5be; failed remote 5a299d87d5d1f707ce5df7da969884e519eafcf0",
    "providers_used": [
      "user-screenshot",
      "repository",
      "GitHub REST API",
      "official-upstream-source"
    ]
  },
  "failure_object": {
    "trigger_input": "release-desktop workflow_dispatch Windows installer build",
    "state_environment": "windows-latest; failed revision 5a299d87d5d1f707ce5df7da969884e519eafcf0; Tauri CLI 2.11.4",
    "failing_signal": "failed to bundle project: hash mismatch of downloaded file",
    "expected_behavior": {
      "statement": "Build and upload a Windows NSIS installer to permit release publishing.",
      "authority_evidence_ids": [
        "EV-002",
        "EV-003"
      ]
    },
    "actual_behavior": "Rust release executable built; NSIS ZIP hash verification failed; Windows exited 1 and publish skipped.",
    "affected_boundary": "NSIS toolchain HTTP download and digest verification",
    "nearby_objects_not_accepted": [
      "Rust warnings",
      "PowerShell final throw",
      "macOS success",
      "A successful retry without failed-response evidence"
    ]
  },
  "evidence": [
    {
      "id": "EV-001",
      "kind": "runtime",
      "provider": "user screenshot / GitHub REST API",
      "summary": "Screenshot log lines 851-866: release compilation completed; NSIS 3.11 ZIP download failed at validating hash; PowerShell propagated exit 1. GitHub attempt 1 has matching Windows duration 7m28s and build-step duration 6m17s.",
      "source_anchor": {
        "type": "url",
        "ref": "https://api.github.com/repos/yaowu-ai/sector-desktop/actions/runs/46591954585/attempts/1/jobs"
      },
      "captured_at": "2026-12-01T15:20:25+08:00",
      "scope": "reported-instance",
      "same_failure_object": true,
      "same_causal_chain": true,
      "redacted": true,
      "proves": [
        "The exact failure is before NSIS extraction, after Rust compilation."
      ],
      "does_not_prove": [
        "Does not expose downloaded bytes or actual digest."
      ]
    },
    {
      "id": "EV-002",
      "kind": "config",
      "provider": "repository / official Tauri source",
      "summary": "Workflow installs dependencies using the frozen lockfile, builds NSIS on Windows, uploads the EXE and requires all platform builds for publish.",
      "source_anchor": {
        "type": "file-line",
        "ref": ".github/workflows/release-desktop.yml:49",
        "path": ".github/workflows/release-desktop.yml",
        "content_sha256": "bd8d2ac97a233870a11b3c5d8dd3ed9c03099bb82c6a245ac3a29b997f8058be"
      },
      "captured_at": "2026-12-01T15:20:25+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Expected release output is the NSIS installer."
      ],
      "does_not_prove": [
        "Local workflow alone does not prove runner state."
      ]
    },
    {
      "id": "EV-003",
      "kind": "official-docs",
      "provider": "repository / official Tauri source",
      "summary": "CLI 2.11.4 NSIS source lines 37-41 and 113-120 pins NSIS 3.11 ZIP SHA-1 EF7FF767E5CBD9EDD22ADD3A32C9B8F4500BB10D and verifies before extracting.",
      "source_anchor": {
        "type": "url",
        "ref": "https://raw.githubusercontent.com/tauri-apps/tauri/tauri-cli-v2.11.4/crates/tauri-bundler/src/bundle/windows/nsis/mod.rs"
      },
      "captured_at": "2026-12-01T15:20:25+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Reported URL and failure ordering match pinned bundler source."
      ],
      "does_not_prove": [
        "Does not prove a change to upstream asset bytes."
      ]
    },
    {
      "id": "EV-004",
      "kind": "official-docs",
      "provider": "repository / official Tauri source",
      "summary": "download_and_verify downloads once, hashes received bytes, and returns HashError for unequal digest.",
      "source_anchor": {
        "type": "url",
        "ref": "https://raw.githubusercontent.com/tauri-apps/tauri/tauri-cli-v2.11.4/crates/tauri-bundler/src/utils/http_utils.rs"
      },
      "captured_at": "2026-12-01T15:20:25+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "The hash error represents unequal downloaded content and expected digest."
      ],
      "does_not_prove": [
        "Does not prove why content differs or that a retry would succeed."
      ]
    },
    {
      "id": "EV-005",
      "kind": "runtime",
      "provider": "user screenshot / GitHub REST API",
      "summary": "Prior successful run 46455153147 at SHA 42cc7ab072ac95f50b038ae0e6f1d0c06a21c647 and failed run 46591954585 at SHA 5a299d87d5d1f707ce5df7da969884e519eafcf0 have identical compared lockfile and desktop-build.ps1 via GitHub contents API. SHA-256 of normalized fetched content: e433c54d0587088ba23c4aef04f2142fbaa6a2f7d616d4a6944016c5a935fb2d and 305bb015873e2f327318204542ad2fde3a4eaf06037ffe0ec0bdd8c96bfd0be5.",
      "source_anchor": {
        "type": "url",
        "ref": "https://api.github.com/repos/yaowu-ai/sector-desktop/actions/runs/46455153147"
      },
      "captured_at": "2026-12-01T15:20:25+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Compared dependency lockfile and Windows build script did not change."
      ],
      "does_not_prove": [
        "Does not prove identical cache, runner, network, or all project source."
      ]
    },
    {
      "id": "EV-006",
      "kind": "official-docs",
      "provider": "repository / official Tauri source",
      "summary": "Current GitHub release metadata: nsis-3.11.zip size 2361546, updated 2025-11-16, SHA-256 c7d27f780ddb6cffb4730138cd1591e841f4b7edb155856901cdf5f214394fa1.",
      "source_anchor": {
        "type": "url",
        "ref": "https://github.com/tauri-apps/binary-releases/releases/expanded_assets/nsis-3.11"
      },
      "captured_at": "2026-12-01T15:20:25+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "An independently published digest is available for a future response capture."
      ],
      "does_not_prove": [
        "Metadata does not prove failed runner response bytes."
      ]
    }
  ],
  "claims": [
    {
      "id": "CL-001",
      "status": "observed",
      "statement": "The reported failure is NSIS ZIP verification after successful compilation.",
      "evidence_ids": [
        "EV-001",
        "EV-003",
        "EV-004"
      ],
      "does_not_prove": [
        "Does not identify why the response bytes differ."
      ],
      "consumers": [
        "diagnosis-summary",
        "hypothesis-challenge"
      ]
    },
    {
      "id": "CL-002",
      "status": "observed",
      "statement": "The preceding successful release uses the same compared lockfile and Windows build script.",
      "evidence_ids": [
        "EV-005"
      ],
      "does_not_prove": [
        "Does not prove identical runner or HTTP state."
      ],
      "consumers": [
        "hypothesis-challenge"
      ]
    }
  ],
  "hypotheses": [
    {
      "id": "H-001",
      "status": "open",
      "statement": "The failed runner received truncated or substituted response content.",
      "evidence_for_ids": [
        "EV-001",
        "EV-004",
        "EV-005"
      ],
      "evidence_against_ids": [],
      "challenge": "Capture response length, content type, SHA-1 and SHA-256 and compare with authoritative digests.",
      "would_disprove": "Reproducible complete upstream ZIP that differs from the pinned digest."
    },
    {
      "id": "H-002",
      "status": "open",
      "statement": "The current delivered upstream ZIP consistently differs from the pinned digest.",
      "evidence_for_ids": [
        "EV-001",
        "EV-003"
      ],
      "evidence_against_ids": [
        "EV-005",
        "EV-006"
      ],
      "challenge": "Hash a complete fresh runner download and compare both SHA-1 and GitHub asset SHA-256.",
      "would_disprove": "A fresh download matches both authoritative digests."
    },
    {
      "id": "H-003",
      "status": "ruled-out",
      "statement": "Compiler warnings directly caused the failed NSIS hash comparison.",
      "evidence_for_ids": [],
      "evidence_against_ids": [
        "EV-001",
        "EV-003",
        "EV-004"
      ],
      "challenge": "Check successful compilation and subsequent NSIS verification ordering.",
      "would_disprove": "Evidence of a compiler failure before the bundler stage."
    }
  ],
  "causal_chain": {
    "first_wrong_step": null,
    "first_wrong_step_edge_id": null,
    "edges": [
      {
        "id": "EDGE-001",
        "from": "Release executable built",
        "to": "NSIS ZIP verification fails",
        "relation": "Bundler downloads the ZIP and rejects its digest before extraction.",
        "evidence_ids": [
          "EV-001",
          "EV-003",
          "EV-004"
        ]
      },
      {
        "id": "EDGE-002",
        "from": "NSIS ZIP verification fails",
        "to": "Windows fails and publish skips",
        "relation": "Bundler failure propagates exit 1 to the required workflow job.",
        "evidence_ids": [
          "EV-001",
          "EV-002"
        ]
      }
    ]
  },
  "contradictions": [],
  "open_unknowns": [
    {
      "id": "U-001",
      "question": "Why did the failed runner download differ from the expected NSIS digest?",
      "impact": "may-change-root-cause",
      "owner": "GitHub runner download evidence",
      "next_step": "Capture actual response length, content type and digests on recurrence. Original byte stream is unavailable; unauthenticated job logs endpoint returned 403."
    },
    {
      "id": "U-002",
      "question": "Will already-running attempt 2 pass NSIS verification and release publishing?",
      "impact": "may-change-repair",
      "owner": "GitHub Actions",
      "next_step": "Inspect the existing rerun. A successful retry alone proves recovery, not a durable causal repair."
    }
  ],
  "repair_handoff": {
    "readiness": "BLOCKED",
    "consumer": "$code-bugfix",
    "root_cause_claim_id": null,
    "repair_boundary": null,
    "regression_observable": null,
    "constraints": [
      "Preserve hash checks.",
      "Do not infer dependency incompatibility from this symptom.",
      "Do not edit application Rust code based on warnings."
    ],
    "risk_decisions": []
  }
}
```

## Diagnosis Summary

PARTIAL_EVIDENCE. 已定位 NSIS ZIP 下载后的哈希校验失败；错误内容来源尚未证明。未修改应用或发布配置。

## Source Context

Failed run: https://github.com/yaowu-ai/sector-desktop/actions/runs/46591954585 . Local and failed remote revisions are explicitly distinguished above.

## Failure Object

Rust release executable built; NSIS ZIP hash verification failed; Windows exited 1 and publish skipped.

## Evidence Ledger

- EV-001: Screenshot log lines 851-866: release compilation completed; NSIS 3.11 ZIP download failed at validating hash; PowerShell propagated exit 1. GitHub attempt 1 has matching Windows duration 7m28s and build-step duration 6m17s.
  Anchor: https://api.github.com/repos/yaowu-ai/sector-desktop/actions/runs/46591954585/attempts/1/jobs
  Does not prove: Does not expose downloaded bytes or actual digest.
- EV-002: Workflow installs dependencies using the frozen lockfile, builds NSIS on Windows, uploads the EXE and requires all platform builds for publish.
  Anchor: .github/workflows/release-desktop.yml:49
  Does not prove: Local workflow alone does not prove runner state.
- EV-003: CLI 2.11.4 NSIS source lines 37-41 and 113-120 pins NSIS 3.11 ZIP SHA-1 EF7FF767E5CBD9EDD22ADD3A32C9B8F4500BB10D and verifies before extracting.
  Anchor: https://raw.githubusercontent.com/tauri-apps/tauri/tauri-cli-v2.11.4/crates/tauri-bundler/src/bundle/windows/nsis/mod.rs
  Does not prove: Does not prove a change to upstream asset bytes.
- EV-004: download_and_verify downloads once, hashes received bytes, and returns HashError for unequal digest.
  Anchor: https://raw.githubusercontent.com/tauri-apps/tauri/tauri-cli-v2.11.4/crates/tauri-bundler/src/utils/http_utils.rs
  Does not prove: Does not prove why content differs or that a retry would succeed.
- EV-005: Prior successful run 46455153147 at SHA 42cc7ab072ac95f50b038ae0e6f1d0c06a21c647 and failed run 46591954585 at SHA 5a299d87d5d1f707ce5df7da969884e519eafcf0 have identical compared lockfile and desktop-build.ps1 via GitHub contents API. SHA-256 of normalized fetched content: e433c54d0587088ba23c4aef04f2142fbaa6a2f7d616d4a6944016c5a935fb2d and 305bb015873e2f327318204542ad2fde3a4eaf06037ffe0ec0bdd8c96bfd0be5.
  Anchor: https://api.github.com/repos/yaowu-ai/sector-desktop/actions/runs/46455153147
  Does not prove: Does not prove identical cache, runner, network, or all project source.
- EV-006: Current GitHub release metadata: nsis-3.11.zip size 2361546, updated 2025-11-16, SHA-256 c7d27f780ddb6cffb4730138cd1591e841f4b7edb155856901cdf5f214394fa1.
  Anchor: https://github.com/tauri-apps/binary-releases/releases/expanded_assets/nsis-3.11
  Does not prove: Metadata does not prove failed runner response bytes.

## Claims

- CL-001 (observed): The reported failure is NSIS ZIP verification after successful compilation. Evidence: EV-001, EV-003, EV-004.
- CL-002 (observed): The preceding successful release uses the same compared lockfile and Windows build script. Evidence: EV-005.

## Hypotheses

- H-001 (open): The failed runner received truncated or substituted response content. Challenge: Capture response length, content type, SHA-1 and SHA-256 and compare with authoritative digests.
- H-002 (open): The current delivered upstream ZIP consistently differs from the pinned digest. Challenge: Hash a complete fresh runner download and compare both SHA-1 and GitHub asset SHA-256.
- H-003 (ruled-out): Compiler warnings directly caused the failed NSIS hash comparison. Challenge: Check successful compilation and subsequent NSIS verification ordering.

## Causal Chain

Release binary built -> NSIS digest rejected -> bundler exit 1 -> Windows failed -> publish skipped. First wrong step remains unknown because original response bytes were not captured.

## Contradictions

None observed. Prior success does not imply identical HTTP/cache state.

## Open Unknowns

- U-001: Why did the failed runner download differ from the expected NSIS digest? Next: Capture actual response length, content type and digests on recurrence. Original byte stream is unavailable; unauthenticated job logs endpoint returned 403.
- U-002: Will already-running attempt 2 pass NSIS verification and release publishing? Next: Inspect the existing rerun. A successful retry alone proves recovery, not a durable causal repair.

## Repair Handoff

BLOCKED for causal repair. Inspect the already-running Windows retry as the immediate recovery check. On recurrence, capture response metadata and digests before deciding on bounded download retries or dependency changes.
