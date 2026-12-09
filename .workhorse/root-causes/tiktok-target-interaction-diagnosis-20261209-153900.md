# Root Cause Report

## Machine Handoff

```json
{
  "schema_version": 1,
  "kind": "root-cause-report",
  "producer": "root-cause-analysis",
  "report_id": "tiktok-target-interaction-diagnosis-20261209-153900",
  "created_at": "2026-12-09T15:39:00+08:00",
  "status": "PARTIAL_EVIDENCE",
  "source_context": {
    "analysis_class": "non-trivial",
    "trivial_basis": null,
    "investigation_boundary": "Read-only diagnosis of four supplied desktop screenshots, target-only TikTok engagement source, and deterministic local unit/probe behavior. No production code, client data, or external accounts changed.",
    "repository_root": "E:\\YAOWU\\yangHao\\account-matrix",
    "code_revision": "12cf1a64e8aed984846233e10ce184e98528d729",
    "providers_used": [
      "repository",
      "user-provided screenshots and clarification",
      "local unittest and injected probes"
    ]
  },
  "failure_object": {
    "trigger_input": "Desktop target-account interaction run on two reported clients.",
    "state_environment": "TikTok desktop target flow; one client shows Bit browser online, the other ix browser online; user confirms latest source packaging.",
    "failing_signal": "Like state_reverted, comment previous_submission_unconfirmed, plus second-client target_profile_content_timeout and follow locator Timeout 500ms.",
    "expected_behavior": {
      "statement": "Only stable observed actions count as success; unresolved target operations remain pending; explicit no-new-videos is a skip.",
      "authority_evidence_ids": [
        "EV-009"
      ]
    },
    "actual_behavior": "Likes and comments count zero for the displayed failing video; target remains pending/partial_failed; second client also has unresolved follow and another target fetch failure.",
    "affected_boundary": "TikTok target engagement observation, persisted progress, profile-content and follow-control lookup.",
    "nearby_objects_not_accepted": [
      "General FYP like/comment success counts do not prove target-video success.",
      "Browser online status does not prove TikTok login/action acceptance.",
      "No-new-videos skip is not content fetch timeout."
    ]
  },
  "evidence": [
    {
      "id": "EV-001",
      "kind": "user",
      "provider": "user-provided screenshots, first request",
      "summary": "First desktop: target like reports one down, one up, one observed click, states true,true,false; comment status unknown with previous_submission_unconfirmed; another target skipped for no_new_videos.",
      "source_anchor": {
        "type": "user-statement",
        "ref": "First request attachments ee970789 and c43039d6; action times 2026-12-09 12:16-12:17 as displayed, timezone not independently verified."
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "reported-instance",
      "same_failure_object": true,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "The displayed like state reverted after a single instrumented click.",
        "The displayed target comment state is unknown; no-new-videos is a distinct skip."
      ],
      "does_not_prove": [
        "No browser trace or platform request response.",
        "Does not prove why the state changed or that a comment actually reached the server."
      ]
    },
    {
      "id": "EV-002",
      "kind": "user",
      "provider": "user-provided screenshots, follow-up request",
      "summary": "Second desktop has the same like/comment signals, plus target_profile_content_timeout and a 500ms locator timeout involving user-title/user-subtitle/h1/h2 nth(2); follow_resolved is false.",
      "source_anchor": {
        "type": "user-statement",
        "ref": "Follow-up attachments 27928ae2 and 37278adc; action times 2026-12-09 12:03-12:04 as displayed, timezone not independently verified."
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "reported-instance",
      "same_failure_object": true,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Both desktops share the like/comment failure class.",
        "The second desktop also records independent fetch and follow-stage timeouts."
      ],
      "does_not_prove": [
        "Does not identify the exact failing Playwright API call without stack trace.",
        "Does not establish a shared root cause across stages."
      ]
    },
    {
      "id": "EV-003",
      "kind": "source",
      "provider": "repository",
      "summary": "Like action sends one mouse down/up pair. Confirmation samples every 500ms and returns state_reverted on false after previously observing true.",
      "source_anchor": {
        "type": "file-line",
        "ref": "src/platforms/tiktok/engagement.py:169-267",
        "path": "src/platforms/tiktok/engagement.py",
        "content_sha256": "53392fb6f360b7dfa92018aa1175337df420042f9ff86389ecf971e1e876a419"
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "down_requests/up_requests count mouse protocol calls, not HTTP API requests.",
        "The inspected path does not retry the toggle during confirmation."
      ],
      "does_not_prove": [
        "Does not explain a remote state rollback or rule out other actors outside this instrumented action."
      ]
    },
    {
      "id": "EV-004",
      "kind": "source",
      "provider": "repository",
      "summary": "Comment uncertainty is checkpointed before submission dispatch. Existing unknown progress returns previous_submission_unconfirmed without resubmission. Confirmation after dispatch relies on editor clearing.",
      "source_anchor": {
        "type": "file-line",
        "ref": "src/platforms/tiktok/engagement.py:274-347,410-440",
        "path": "src/platforms/tiktok/engagement.py",
        "content_sha256": "53392fb6f360b7dfa92018aa1175337df420042f9ff86389ecf971e1e876a419"
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Unknown means unresolved submission outcome; it does not equal proven rejection.",
        "The current unknown branch suppresses repeat posting."
      ],
      "does_not_prove": [
        "Does not identify the original unknown cause for these users or prove server-side comment persistence."
      ]
    },
    {
      "id": "EV-005",
      "kind": "source",
      "provider": "repository",
      "summary": "Profile video scan has an 8-second deadline and at most 16 polls, looking for video links or explicit empty/unavailable/verification states; otherwise raises target_profile_content_timeout.",
      "source_anchor": {
        "type": "file-line",
        "ref": "src/platforms/tiktok/engagement.py:20-85",
        "path": "src/platforms/tiktok/engagement.py",
        "content_sha256": "53392fb6f360b7dfa92018aa1175337df420042f9ff86389ecf971e1e876a419"
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Content timeout is distinct from explicit empty profile and no-new-videos watermark skip."
      ],
      "does_not_prove": [
        "Does not prove slow network, verification, account restrictions, or changed markup for the reported profile."
      ]
    },
    {
      "id": "EV-006",
      "kind": "source",
      "provider": "repository",
      "summary": "Profile title scan uses positional locators and inner_text(timeout=500); follow-control lookup also reads bounding boxes with timeout=500. Exceptions can escape the initial lookup.",
      "source_anchor": {
        "type": "file-line",
        "ref": "src/platforms/tiktok/target_page.py:37-78",
        "path": "src/platforms/tiktok/target_page.py",
        "content_sha256": "f3ca5559a2c325cddcd9b3f9f9b296f398eb8c489fded460706fefadc457fe7f"
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "There are 500ms element reads in title/follow-control lookup.",
        "The screenshot selector belongs to the profile-title lookup path."
      ],
      "does_not_prove": [
        "No incident stack trace selects inner_text versus title bounding_box as the exact failing call.",
        "DOM replacement during the incident remains a hypothesis."
      ]
    },
    {
      "id": "EV-007",
      "kind": "source",
      "provider": "repository",
      "summary": "Follow errors set follow_resolved false; like/comment unresolved states produce target_pending and stop newer-video completion for this target; accumulated errors become partial_failed.",
      "source_anchor": {
        "type": "file-line",
        "ref": "src/platforms/tiktok/target.py:68-131,193-315",
        "path": "src/platforms/tiktok/target.py",
        "content_sha256": "ade9489bb6cb0f546bbf4685ce0fed2efc4b287eafe4613ac20bc4d320ee22ef"
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Pending and summary errors propagate unresolved target operations.",
        "A follow failure does not itself prevent the subsequent video-fetch attempt."
      ],
      "does_not_prove": [
        "Summary errors are not independent proof of the original failure mechanism."
      ]
    },
    {
      "id": "EV-008",
      "kind": "source",
      "provider": "repository",
      "summary": "Absent progress rows fall back to legacy target_engagements: commented=false becomes comment_status=unknown.",
      "source_anchor": {
        "type": "file-line",
        "ref": "src/core/runtime.py:507-523",
        "path": "src/core/runtime.py",
        "content_sha256": "a4fa77255c687183778e7b39cc5d3e43970b728170a6a7a6187b184e99309e45"
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Legacy false comment flags can produce the same unknown state without proof of submission."
      ],
      "does_not_prove": [
        "Does not prove these clients used the legacy fallback."
      ]
    },
    {
      "id": "EV-009",
      "kind": "test",
      "provider": "repository",
      "summary": "Tests require reverted red-heart states not to count as success and assert one click plus failure/pending persistence.",
      "source_anchor": {
        "type": "file-line",
        "ref": "src/test_tiktok_target_like_confirmation_unit.py:35-47,109-124,159-190",
        "path": "src/test_tiktok_target_like_confirmation_unit.py",
        "content_sha256": "6fc3d61fdbc0442cdc79374d161fc7d49b4b14546d937fbfa3241c1c7e849c0a"
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "supporting",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Repository test authority requires stable observed state rather than immediate optimistic success."
      ],
      "does_not_prove": [
        "Mocks do not prove the remote platform outcome."
      ]
    },
    {
      "id": "EV-010",
      "kind": "runtime",
      "provider": "local unittest",
      "summary": "53 focused existing tests passed in 0.151s; initial broader 57-test run had 56 passes and one tempfile/database-open environment error.",
      "source_anchor": {
        "type": "command",
        "ref": "From src with .runtime-build-venv/Scripts/python.exe -B: unittest test_tiktok_target_like_confirmation_unit test_tiktok_target_retry_unit.TargetRetryTests test_tiktok_target_retry_unit.TargetActionRetryTests test_tiktok_target_recognition_results_unit"
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Focused code branches and in-memory orchestration behavior pass existing regressions."
      ],
      "does_not_prove": [
        "Not an end-to-end reproduction against either reported browser.",
        "The file-backed storage test was excluded from the focused rerun due to local temporary-directory permissions."
      ]
    },
    {
      "id": "EV-011",
      "kind": "runtime",
      "provider": "local inline Python probe",
      "summary": "With one visible profile-title locator whose inner_text raises TimeoutError, follow_target_profile propagates immediately; follow click count=0 and retry wait count=0.",
      "source_anchor": {
        "type": "command",
        "ref": "Inline Python stdin probe in this chat: MagicMock page at /@brand; locator count=1, nth returns visible title; title.inner_text.side_effect=TimeoutError; call follow_target_profile and assert one read with timeout=500, human_click_locator not called, wait_for_timeout.call_count=0."
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "A title-read timeout bypasses the intended repeated initial control lookup in current code."
      ],
      "does_not_prove": [
        "Injected timeout proves local propagation only; it does not prove the incident DOM replacement cause."
      ]
    },
    {
      "id": "EV-012",
      "kind": "user",
      "provider": "user clarification",
      "summary": "User confirms both desktop clients were packaged using the latest account-matrix code.",
      "source_anchor": {
        "type": "user-statement",
        "ref": "Reply to client-version question in this chat: latest account-matrix code packaged."
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "reported-instance",
      "same_failure_object": true,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "Analyze the current repository as the user-confirmed implementation."
      ],
      "does_not_prove": [
        "No binary hash or build manifest independently ties a client to an exact commit."
      ]
    },
    {
      "id": "EV-013",
      "kind": "runtime",
      "provider": "local in-memory Python probe",
      "summary": "Fresh in-memory schema plus a legacy completed record with liked=false/commented=false returns comment_status=unknown while action_log remains empty; no browser used.",
      "source_anchor": {
        "type": "command",
        "ref": "From src: initialize_db_schema(sqlite3.connect(\":memory:\")); record_target_engagement(conn,\"tiktok\",\"acc\",\"brand\",\"103\",False,False); assert get_target_progress(conn,\"tiktok\",\"acc\",\"brand\",\"103\")[\"comment_status\"]==\"unknown\"; assert action_log count==0."
      },
      "captured_at": "2026-12-09T15:39:00+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "previous unknown progress need not originate in a real submission attempt."
      ],
      "does_not_prove": [
        "Does not identify the source of unknown state in the reported clients."
      ]
    }
  ],
  "claims": [
    {
      "id": "CL-001",
      "status": "observed",
      "statement": "Both desktop screenshots show the same like-reversion and unresolved-comment class; the second additionally has fetch and follow-lookup timeouts.",
      "evidence_ids": [
        "EV-001",
        "EV-002"
      ],
      "does_not_prove": [
        "A shared symptom does not prove a shared root cause."
      ],
      "consumers": [
        "human diagnosis",
        "future evidence collection"
      ]
    },
    {
      "id": "CL-002",
      "status": "observed",
      "statement": "The reported instrumented like action shows one click followed by observed liked-to-unliked transition; current confirmation logic flags this as failed.",
      "evidence_ids": [
        "EV-001",
        "EV-002",
        "EV-003",
        "EV-009"
      ],
      "does_not_prove": [
        "Does not prove whether the platform rejected the like or a page state/rerender caused the transition."
      ],
      "consumers": [
        "human diagnosis",
        "future evidence collection"
      ]
    },
    {
      "id": "CL-003",
      "status": "observed",
      "statement": "previous_submission_unconfirmed suppresses a repeat comment based on saved unknown progress, which may also derive from legacy commented=false.",
      "evidence_ids": [
        "EV-004",
        "EV-008",
        "EV-013"
      ],
      "does_not_prove": [
        "Does not prove a previous real click or which path created the reported unknown."
      ],
      "consumers": [
        "human diagnosis",
        "future evidence collection"
      ]
    },
    {
      "id": "CL-004",
      "status": "observed",
      "statement": "The inspected follow-title lookup can turn a transient 500ms read failure into an immediate follow error without using its remaining control-wait polls.",
      "evidence_ids": [
        "EV-006",
        "EV-011"
      ],
      "does_not_prove": [
        "The exact incident API call and reason for the timeout remain unproven."
      ],
      "consumers": [
        "human diagnosis",
        "future evidence collection"
      ]
    },
    {
      "id": "CL-005",
      "status": "observed",
      "statement": "target_profile_content_timeout indicates content was not recognized inside the bounded scan; it is distinct from no_new_videos.",
      "evidence_ids": [
        "EV-001",
        "EV-002",
        "EV-005",
        "EV-007"
      ],
      "does_not_prove": [
        "Does not identify the target profile content or external network state at incident time."
      ],
      "consumers": [
        "human diagnosis",
        "future evidence collection"
      ]
    },
    {
      "id": "CL-006",
      "status": "observed",
      "statement": "Failed or unknown actions propagate into pending and partial_failed, and pending blocks advancement past that video in the target loop.",
      "evidence_ids": [
        "EV-007"
      ],
      "does_not_prove": [
        "Does not explain the initial rollback, submission uncertainty, or locator/content timeout."
      ],
      "consumers": [
        "human diagnosis",
        "future evidence collection"
      ]
    }
  ],
  "hypotheses": [
    {
      "id": "H-001",
      "status": "ruled-out",
      "statement": "The instrumented like action automatically retries its toggle, and that repeated click explains the displayed rollback.",
      "evidence_for_ids": [],
      "evidence_against_ids": [
        "EV-001",
        "EV-002",
        "EV-003"
      ],
      "challenge": "Compare one down/up and observed click with state samples; inspect the action retry path.",
      "would_disprove": "Another trace with multiple trusted clicks in this exact action would invalidate the exclusion; outside actors are outside this narrow hypothesis."
    },
    {
      "id": "H-002",
      "status": "open",
      "statement": "A platform response rejects or rolls back optimistic like state.",
      "evidence_for_ids": [
        "EV-001",
        "EV-002"
      ],
      "evidence_against_ids": [],
      "challenge": "Capture response/failure for the exact like dispatch and correlate with button state.",
      "would_disprove": "Matching successful response and stable server-side like with an unrelated button or DOM reset would favor state recognition instead."
    },
    {
      "id": "H-003",
      "status": "open",
      "statement": "Page rerender, changed control scope, or state recognition produces the apparent liked-to-unliked transition.",
      "evidence_for_ids": [
        "EV-003"
      ],
      "evidence_against_ids": [],
      "challenge": "Capture timestamped node identities, selected video identity, state snapshots, and response outcome.",
      "would_disprove": "A stable same-video control plus explicit matching rejection response would favor a real rollback."
    },
    {
      "id": "H-004",
      "status": "open",
      "statement": "The reported unknown comment originated in legacy commented=false rather than an actual attempted post.",
      "evidence_for_ids": [
        "EV-008",
        "EV-013"
      ],
      "evidence_against_ids": [],
      "challenge": "Read only the reported account/video progress history and original comment diagnostics in the client evidence.",
      "would_disprove": "An earlier matching submission_attempted record and no legacy path would disprove the legacy explanation for that client."
    },
    {
      "id": "H-005",
      "status": "open",
      "statement": "DOM replacement during the positional profile-title lookup triggered the 500ms follow error.",
      "evidence_for_ids": [
        "EV-002",
        "EV-006",
        "EV-011"
      ],
      "evidence_against_ids": [],
      "challenge": "Obtain full stack and timestamped DOM/locator trace for the same follow operation.",
      "would_disprove": "A stack identifying another cause, such as a stalled browser protocol with unchanged DOM, would refute DOM replacement as the cause."
    },
    {
      "id": "H-006",
      "status": "open",
      "statement": "Profile video content was delayed or not recognized before the fetch deadline.",
      "evidence_for_ids": [
        "EV-002",
        "EV-005"
      ],
      "evidence_against_ids": [],
      "challenge": "Capture the failing profile screenshot/DOM summary and profile-content request responses within its scan window.",
      "would_disprove": "Usable matching video links observed by the same scan before deadline would point to a different local defect."
    }
  ],
  "causal_chain": {
    "first_wrong_step": null,
    "first_wrong_step_edge_id": null,
    "edges": [
      {
        "id": "EDGE-001",
        "from": "Instrumented target like click yields observed true,true,false states",
        "to": "Like confirmation reports state_reverted",
        "relation": "Current confirmation branch rejects a false state after observing true.",
        "evidence_ids": [
          "EV-001",
          "EV-002",
          "EV-003"
        ]
      },
      {
        "id": "EDGE-002",
        "from": "Like confirmation reports state_reverted",
        "to": "Target operation remains failed/pending and summary partial_failed",
        "relation": "The target aggregator persists unresolved action progress rather than advancing completion.",
        "evidence_ids": [
          "EV-001",
          "EV-002",
          "EV-007"
        ]
      }
    ]
  },
  "contradictions": [],
  "open_unknowns": [
    {
      "id": "U-001",
      "question": "What causes the reported same-video like state rollback: remote rejection or page/control state change?",
      "impact": "may-change-root-cause",
      "owner": "Incident browser trace and matching platform response",
      "next_step": "Capture a single target-like attempt with response status/business result, node/video identity and timestamped state samples; redact credentials."
    },
    {
      "id": "U-002",
      "question": "Which original event or legacy record produced the reported comment unknown state?",
      "impact": "may-change-repair",
      "owner": "Client-local historical target progress and action diagnostics",
      "next_step": "Obtain the first matching target-comment diagnostics and minimal progress provenance, rather than resubmitting or clearing progress."
    },
    {
      "id": "U-003",
      "question": "Which API call timed out and what was the profile DOM at that moment?",
      "impact": "may-change-root-cause",
      "owner": "Second client full exception stack / locator trace",
      "next_step": "Collect the bounded follow-operation stack and DOM summary to distinguish title inner_text from bounding_box and rerender from transport delay."
    },
    {
      "id": "U-004",
      "question": "Why were matching video links or explicit empty state absent during the fetch window?",
      "impact": "may-change-root-cause",
      "owner": "Second client profile-content trace",
      "next_step": "Collect failing-profile screenshot and bounded content/network diagnostics during the timeout, not current page state."
    }
  ],
  "repair_handoff": {
    "readiness": "BLOCKED",
    "consumer": "$code-bugfix",
    "root_cause_claim_id": null,
    "repair_boundary": null,
    "regression_observable": null,
    "constraints": [
      "Diagnosis only; no production code or client state changed.",
      "Do not infer account restriction from rollback alone.",
      "Do not treat unknown comment as confirmed failure or automatic retry authorization."
    ],
    "risk_decisions": []
  }
}
```

## Diagnosis Summary

结论：两组截图的点赞回退与评论未知属于同类现象；第二组另含主页内容获取超时与关注控件读取超时，尚不能归为同一根因。状态 PARTIAL_EVIDENCE。已确认代码机制，未锁定实际首个错误步骤。

## Source Context

用户确认使用当前仓库最新代码打包。仓库版本见 Machine Handoff；未独立比对二进制。范围仅含截图、源代码、现有测试及两个内存/注入探针。原始账户、目标及视频标识未持久化。

## Failure Object

桌面端执行 TikTok 目标互动：点击后点赞状态回退，评论进度未知，任务保持待完成；第二客户端还出现另一个目标内容获取超时和关注标题定位读取超时。通用养号成功记录、浏览器在线和无新视频跳过均不能替代这些具体动作的证据。

## Evidence Ledger

| ID | Provider | Minimal observation | Anchor |
| --- | --- | --- | --- |
| EV-001 | user-provided screenshots, first request | First desktop: target like reports one down, one up, one observed click, states true,true,false; comment status unknown with previous_submission_unconfirmed; another target skipped for no_new_videos. | First request attachments ee970789 and c43039d6; action times 2026-12-09 12:16-12:17 as displayed, timezone not independently verified. |
| EV-002 | user-provided screenshots, follow-up request | Second desktop has the same like/comment signals, plus target_profile_content_timeout and a 500ms locator timeout involving user-title/user-subtitle/h1/h2 nth(2); follow_resolved is false. | Follow-up attachments 27928ae2 and 37278adc; action times 2026-12-09 12:03-12:04 as displayed, timezone not independently verified. |
| EV-003 | repository | Like action sends one mouse down/up pair. Confirmation samples every 500ms and returns state_reverted on false after previously observing true. | src/platforms/tiktok/engagement.py:169-267 |
| EV-004 | repository | Comment uncertainty is checkpointed before submission dispatch. Existing unknown progress returns previous_submission_unconfirmed without resubmission. Confirmation after dispatch relies on editor clearing. | src/platforms/tiktok/engagement.py:274-347,410-440 |
| EV-005 | repository | Profile video scan has an 8-second deadline and at most 16 polls, looking for video links or explicit empty/unavailable/verification states; otherwise raises target_profile_content_timeout. | src/platforms/tiktok/engagement.py:20-85 |
| EV-006 | repository | Profile title scan uses positional locators and inner_text(timeout=500); follow-control lookup also reads bounding boxes with timeout=500. Exceptions can escape the initial lookup. | src/platforms/tiktok/target_page.py:37-78 |
| EV-007 | repository | Follow errors set follow_resolved false; like/comment unresolved states produce target_pending and stop newer-video completion for this target; accumulated errors become partial_failed. | src/platforms/tiktok/target.py:68-131,193-315 |
| EV-008 | repository | Absent progress rows fall back to legacy target_engagements: commented=false becomes comment_status=unknown. | src/core/runtime.py:507-523 |
| EV-009 | repository | Tests require reverted red-heart states not to count as success and assert one click plus failure/pending persistence. | src/test_tiktok_target_like_confirmation_unit.py:35-47,109-124,159-190 |
| EV-010 | local unittest | 53 focused existing tests passed in 0.151s; initial broader 57-test run had 56 passes and one tempfile/database-open environment error. | From src with .runtime-build-venv/Scripts/python.exe -B: unittest test_tiktok_target_like_confirmation_unit test_tiktok_target_retry_unit.TargetRetryTests test_tiktok_target_retry_unit.TargetActionRetryTests test_tiktok_target_recognition_results_unit |
| EV-011 | local inline Python probe | With one visible profile-title locator whose inner_text raises TimeoutError, follow_target_profile propagates immediately; follow click count=0 and retry wait count=0. | Inline Python stdin probe in this chat: MagicMock page at /@brand; locator count=1, nth returns visible title; title.inner_text.side_effect=TimeoutError; call follow_target_profile and assert one read with timeout=500, human_click_locator not called, wait_for_timeout.call_count=0. |
| EV-012 | user clarification | User confirms both desktop clients were packaged using the latest account-matrix code. | Reply to client-version question in this chat: latest account-matrix code packaged. |
| EV-013 | local in-memory Python probe | Fresh in-memory schema plus a legacy completed record with liked=false/commented=false returns comment_status=unknown while action_log remains empty; no browser used. | From src: initialize_db_schema(sqlite3.connect(":memory:")); record_target_engagement(conn,"tiktok","acc","brand","103",False,False); assert get_target_progress(conn,"tiktok","acc","brand","103")["comment_status"]=="unknown"; assert action_log count==0. |

各项证明范围、限制、文件 SHA-256 与采集时间以 Machine Handoff 为准。

## Claims

- CL-001 (observed): Both desktop screenshots show the same like-reversion and unresolved-comment class; the second additionally has fetch and follow-lookup timeouts. Evidence: EV-001, EV-002. Limit: A shared symptom does not prove a shared root cause.
- CL-002 (observed): The reported instrumented like action shows one click followed by observed liked-to-unliked transition; current confirmation logic flags this as failed. Evidence: EV-001, EV-002, EV-003, EV-009. Limit: Does not prove whether the platform rejected the like or a page state/rerender caused the transition.
- CL-003 (observed): previous_submission_unconfirmed suppresses a repeat comment based on saved unknown progress, which may also derive from legacy commented=false. Evidence: EV-004, EV-008, EV-013. Limit: Does not prove a previous real click or which path created the reported unknown.
- CL-004 (observed): The inspected follow-title lookup can turn a transient 500ms read failure into an immediate follow error without using its remaining control-wait polls. Evidence: EV-006, EV-011. Limit: The exact incident API call and reason for the timeout remain unproven.
- CL-005 (observed): target_profile_content_timeout indicates content was not recognized inside the bounded scan; it is distinct from no_new_videos. Evidence: EV-001, EV-002, EV-005, EV-007. Limit: Does not identify the target profile content or external network state at incident time.
- CL-006 (observed): Failed or unknown actions propagate into pending and partial_failed, and pending blocks advancement past that video in the target loop. Evidence: EV-007. Limit: Does not explain the initial rollback, submission uncertainty, or locator/content timeout.

## Hypotheses

- H-001 (ruled-out): The instrumented like action automatically retries its toggle, and that repeated click explains the displayed rollback. For: []; against: ['EV-001', 'EV-002', 'EV-003']. Challenge: Compare one down/up and observed click with state samples; inspect the action retry path. Disproof: Another trace with multiple trusted clicks in this exact action would invalidate the exclusion; outside actors are outside this narrow hypothesis.
- H-002 (open): A platform response rejects or rolls back optimistic like state. For: ['EV-001', 'EV-002']; against: []. Challenge: Capture response/failure for the exact like dispatch and correlate with button state. Disproof: Matching successful response and stable server-side like with an unrelated button or DOM reset would favor state recognition instead.
- H-003 (open): Page rerender, changed control scope, or state recognition produces the apparent liked-to-unliked transition. For: ['EV-003']; against: []. Challenge: Capture timestamped node identities, selected video identity, state snapshots, and response outcome. Disproof: A stable same-video control plus explicit matching rejection response would favor a real rollback.
- H-004 (open): The reported unknown comment originated in legacy commented=false rather than an actual attempted post. For: ['EV-008', 'EV-013']; against: []. Challenge: Read only the reported account/video progress history and original comment diagnostics in the client evidence. Disproof: An earlier matching submission_attempted record and no legacy path would disprove the legacy explanation for that client.
- H-005 (open): DOM replacement during the positional profile-title lookup triggered the 500ms follow error. For: ['EV-002', 'EV-006', 'EV-011']; against: []. Challenge: Obtain full stack and timestamped DOM/locator trace for the same follow operation. Disproof: A stack identifying another cause, such as a stalled browser protocol with unchanged DOM, would refute DOM replacement as the cause.
- H-006 (open): Profile video content was delayed or not recognized before the fetch deadline. For: ['EV-002', 'EV-005']; against: []. Challenge: Capture the failing profile screenshot/DOM summary and profile-content request responses within its scan window. Disproof: Usable matching video links observed by the same scan before deadline would point to a different local defect.

## Causal Chain

已知传播段：一次被记录的点击 → 状态采样 true,true,false → state_reverted → target_pending / partial_failed。回退之前的首个错误未知。评论未知、关注读取超时及内容获取超时为独立分支，不拼接成虚构单一因果链。

## Contradictions

未观察到可提交的证据矛盾。白色心形及 aria-pressed=false 与最终未赞一致。评论 unknown 虽在界面显示失败，其技术含义仍是结果未确认；存在旧数据回填这一来源，不能断言一定发过评论。

## Open Unknowns

- U-001: What causes the reported same-video like state rollback: remote rejection or page/control state change? Next: Capture a single target-like attempt with response status/business result, node/video identity and timestamped state samples; redact credentials.
- U-002: Which original event or legacy record produced the reported comment unknown state? Next: Obtain the first matching target-comment diagnostics and minimal progress provenance, rather than resubmitting or clearing progress.
- U-003: Which API call timed out and what was the profile DOM at that moment? Next: Collect the bounded follow-operation stack and DOM summary to distinguish title inner_text from bounding_box and rerender from transport delay.
- U-004: Why were matching video links or explicit empty state absent during the fetch window? Next: Collect failing-profile screenshot and bounded content/network diagnostics during the timeout, not current page state.

## Repair Handoff

BLOCKED：不提交修复范围或根因声明。53 项聚焦测试通过，另完成关注超时传播和旧评论标记两个探针。首次 57 项测试中 56 项通过、1 项受本地临时目录权限影响无法打开文件数据库；这是验证环境问题，不是用户事故证据。后续需要同次动作的请求响应、原始评论诊断及完整关注异常栈。
