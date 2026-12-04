# Root Cause Report

## Machine Handoff

```json
{
  "schema_version": 1,
  "kind": "root-cause-report",
  "producer": "root-cause-analysis",
  "report_id": "tiktok-multi-target-actions-20261204-110819",
  "created_at": "2026-12-04T11:08:19+08:00",
  "status": "PARTIAL_EVIDENCE",
  "source_context": {
    "analysis_class": "non-trivial",
    "trivial_basis": null,
    "investigation_boundary": "多目标点赞/关注及进入统计的代码检查；排除用户已保存配置；合成命令不等同现场复现；本轮不修改生产代码",
    "repository_root": "E:\\YAOWU\\yangHao\\account-matrix",
    "code_revision": "58d05fff43fe1260ae06dbe1119188170e230baa",
    "providers_used": [
      "repository",
      "user",
      "local-command"
    ]
  },
  "failure_object": {
    "trigger_input": "多个目标号依次互动",
    "state_environment": "用户Windows TikTok BitBrowser；配置已保存",
    "failing_signal": "第二目标未点赞但评论正常；未关注；部分运行到主页后直接统计登录账号",
    "expected_behavior": {
      "statement": "按已保存策略依次检查目标号并执行或明确跳过互动，完成后统计",
      "authority_evidence_ids": [
        "EV-001",
        "EV-008"
      ]
    },
    "actual_behavior": "用户报告互动缺失；本地代码存在与之兼容的识别跳过、水位过滤和静默完成路径",
    "affected_boundary": "TikTok target/engagement/target_page/runner",
    "nearby_objects_not_accepted": [
      "未保存配置已排除",
      "浅色心形截图不能证明computed fill",
      "可见Follow不证明概率命中或按钮已定位",
      "合成复现不是事故DOM证据"
    ]
  },
  "evidence": [
    {
      "id": "EV-001",
      "kind": "user",
      "provider": "user-attachment-and-statement",
      "summary": "用户报告多个目标号中第二目标出现未点赞但评论正常、未关注，以及进入主页后直接统计登录账号；截图显示浅色心形和Follow按钮。用户明确说明配置已保存，排除未保存配置。标识均省略。",
      "source_anchor": {
        "type": "user-statement",
        "ref": "2026-12-04本轮两张用户截图及最新说明：我已经保存了配置，排除这个问题"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "reported-instance",
      "same_failure_object": true,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "报告现象与配置已保存这一用户事实"
      ],
      "does_not_prove": [
        "截图不是DOM/trace，未提供动作原因、已保存概率、事故水位或构建身份"
      ]
    },
    {
      "id": "EV-002",
      "kind": "source",
      "provider": "repository",
      "summary": "主页标题文本须与handle完全相等；关注定位最多上溯5层且要求距标题纵向小于200；点赞白色只允许纯白两种表达，其他心形颜色直接返回unknown。",
      "source_anchor": {
        "type": "file-line",
        "path": "src/platforms/tiktok/target_page.py",
        "ref": "src/platforms/tiktok/target_page.py:47-96,145-197",
        "content_sha256": "c1c3d57c9544caba899fa967cb85c0d3117ae29d6d1140d3bc1c11e78c05605f"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "识别规则有明确限制"
      ],
      "does_not_prove": [
        "不证明截图DOM恰好命中这些限制"
      ]
    },
    {
      "id": "EV-003",
      "kind": "source",
      "provider": "repository",
      "summary": "点赞找不到按钮、状态未知、命中测试失败时直接返回；评论单独按概率继续；没有针对未执行点赞的就绪轮询。",
      "source_anchor": {
        "type": "file-line",
        "path": "src/platforms/tiktok/engagement.py",
        "ref": "src/platforms/tiktok/engagement.py:100-177,270-325",
        "content_sha256": "dd5c7e71df0bf0bc6389fefa8326bfaa02aa9ae8067e1f59698a8e9ff61f8f43"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "能出现不点击赞但继续评论"
      ],
      "does_not_prove": [
        "不证明现场具体like_reason"
      ]
    },
    {
      "id": "EV-004",
      "kind": "source",
      "provider": "repository",
      "summary": "逐目标遍历；历史关注和关注概率影响关注尝试；opened成功后即使liked=false也写target_engagements；状态未知的like_attempted=false不计like_failures且target_engage仍ok。",
      "source_anchor": {
        "type": "file-line",
        "path": "src/platforms/tiktok/target.py",
        "ref": "src/platforms/tiktok/target.py:45-99,137-204",
        "content_sha256": "b24080742a9d5659b95bce49d3eee0b9b39395ac04a431f2a35d5063284224d0"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "点赞未完成也可记录已处理，且汇总不计一次点赞失败"
      ],
      "does_not_prove": [
        "不证明事故数据库状态"
      ]
    },
    {
      "id": "EV-005",
      "kind": "source",
      "provider": "repository",
      "summary": "关注记录只按本地表判断；水位取每账号每目标所有处理记录的最大video_id，不过滤liked/commented。",
      "source_anchor": {
        "type": "file-line",
        "path": "src/core/runtime.py",
        "ref": "src/core/runtime.py:439-489",
        "content_sha256": "38ea7aa245e32976f26d15fd4b8fd592a200226bf4d8f0065c42f7a3b3dcffeb"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "失败记录可影响后续新视频筛选；历史关注没有现场复查"
      ],
      "does_not_prove": [
        "不证明该次关注是否被历史缓存跳过"
      ]
    },
    {
      "id": "EV-006",
      "kind": "source",
      "provider": "repository",
      "summary": "主页有标题即可就绪；获取视频最多四次扫描、三次800ms滚动等待，扫描到一个目标视频就返回，最终无链接返回空；关注点击后等待0.6至1.5秒只检查一次。",
      "source_anchor": {
        "type": "file-line",
        "path": "src/platforms/tiktok/engagement.py",
        "ref": "src/platforms/tiktok/engagement.py:30-94",
        "content_sha256": "dd5c7e71df0bf0bc6389fefa8326bfaa02aa9ae8067e1f59698a8e9ff61f8f43"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "内容慢加载可能被归为空；关注确认窗口有限"
      ],
      "does_not_prove": [
        "不证明现场加载耗时或关注点击发生"
      ]
    },
    {
      "id": "EV-007",
      "kind": "source",
      "provider": "repository",
      "summary": "目标流程返回后无条件summary.status=ok并collect_profile_after_task。",
      "source_anchor": {
        "type": "file-line",
        "path": "src/platforms/tiktok/runner.py",
        "ref": "src/platforms/tiktok/runner.py:338-353,478-493",
        "content_sha256": "64be06a05d3da72e3c7048828bc3f8006e924eed2d3a2f3c633330300ba9450f"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "全部目标被跳过/内部出错后仍可立即统计当前登录账号"
      ],
      "does_not_prove": [
        "不是统计函数抢占目标流程的证据"
      ]
    },
    {
      "id": "EV-008",
      "kind": "project-docs",
      "provider": "repository",
      "summary": "手册预期检查目标号新视频并按概率互动，按已处理最大video_id维护水位。",
      "source_anchor": {
        "type": "file-line",
        "path": "docs/pc-product-user-manual-v1.md",
        "ref": "docs/pc-product-user-manual-v1.md:563-592",
        "content_sha256": "2265e24b10d755014fde2fe8ddf3100778a18ef153271bb9d8806117bd010077"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "预期业务行为与水位定义"
      ],
      "does_not_prove": [
        "手册没有定义失败点赞补偿策略"
      ]
    },
    {
      "id": "EV-009",
      "kind": "runtime",
      "provider": "local-command",
      "summary": "确定性本地探针：pressed=false配纯白心形返回False；半透明白、灰白、color(srgb 1 1 1)均None。标题为显示名而handle不同则profile_not_ready且无关注按钮。",
      "source_anchor": {
        "type": "command",
        "ref": "本轮stdin Python probe: target_page.toggle_state and profile_title with synthetic snapshots"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "同类识别限制可重现"
      ],
      "does_not_prove": [
        "合成属性不能代表截图实际DOM"
      ]
    },
    {
      "id": "EV-010",
      "kind": "runtime",
      "provider": "local-command",
      "summary": "内存SQLite和真实run_target_engagement：两个目标均返回opened=true、liked=false、like_attempted=false、commented=true后，统计2视频0赞0失败2评论；第二次相同视频均no_new_videos且无engage调用。全部获取异常时也只返回零计数。",
      "source_anchor": {
        "type": "command",
        "ref": "本轮stdin Python probe: run_target_engagement with bounded synthetic dependencies and sqlite3 :memory:"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "证明失败/跳过点赞、写水位、下次跳过、错误不向外传播这一局部链"
      ],
      "does_not_prove": [
        "没有查询实际账号库或复现现场浏览器"
      ]
    },
    {
      "id": "EV-011",
      "kind": "runtime",
      "provider": "local-command",
      "summary": "64项目标号单测通过；未修改生产代码。",
      "source_anchor": {
        "type": "command",
        "ref": ".runtime-build-venv/Scripts/python.exe -m unittest discover -s src -p test_tiktok_target*unit.py -q"
      },
      "captured_at": "2026-12-04T11:08:19+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "redacted": true,
      "proves": [
        "当前既有单测通过"
      ],
      "does_not_prove": [
        "通过不能排除现场选择器和状态识别问题"
      ]
    }
  ],
  "claims": [
    {
      "id": "CL-001",
      "status": "observed",
      "statement": "本地点赞状态未知会不点击而继续评论；此类skip不计like_failures。",
      "evidence_ids": [
        "EV-002",
        "EV-003",
        "EV-004",
        "EV-009"
      ],
      "does_not_prove": [
        "现场是否属于state_unknown仍未知"
      ],
      "consumers": [
        "diagnosis",
        "future-repair-decision"
      ]
    },
    {
      "id": "CL-002",
      "status": "observed",
      "statement": "opened成功后点赞失败或跳过仍写处理记录并参与水位，下次相同视频不补赞；这是当前代码行为，是否改变水位语义需另行明确。",
      "evidence_ids": [
        "EV-004",
        "EV-005",
        "EV-010"
      ],
      "does_not_prove": [
        "不认定所有概率跳过都应重试；不证明事故水位"
      ],
      "consumers": [
        "impact-analysis",
        "future-repair-decision"
      ]
    },
    {
      "id": "CL-003",
      "status": "observed",
      "statement": "当前目标全部跳过或获取失败可以返回零计数，外层仍标ok并立即进入登录账号统计。",
      "evidence_ids": [
        "EV-004",
        "EV-007",
        "EV-010"
      ],
      "does_not_prove": [
        "不能区分事故中究竟因无新视频、空扫描还是页面识别失败而退出"
      ],
      "consumers": [
        "diagnosis",
        "future-repair-decision"
      ]
    }
  ],
  "hypotheses": [
    {
      "id": "H-001",
      "status": "open",
      "statement": "现场点赞因状态或按钮定位/命中检查不通过而跳过，评论独立执行。",
      "evidence_for_ids": [
        "EV-001",
        "EV-002",
        "EV-003"
      ],
      "evidence_against_ids": [],
      "challenge": "查同次target_like reason和心形DOM快照",
      "would_disprove": "日志显示not_attempted且概率未命中，或已发送一次点击后状态回退"
    },
    {
      "id": "H-002",
      "status": "open",
      "statement": "关注因标题/按钮定位、状态确认、本地历史或概率门槛未执行或未确认。",
      "evidence_for_ids": [
        "EV-002",
        "EV-004",
        "EV-005",
        "EV-006"
      ],
      "evidence_against_ids": [],
      "challenge": "关联同次target_follow状态及配置概率和本地历史",
      "would_disprove": "记录证明实际点击并稳定关注，现场截图属于其他时刻"
    },
    {
      "id": "H-003",
      "status": "ruled-out",
      "statement": "未保存表单导致此事故按旧配置执行。",
      "evidence_for_ids": [],
      "evidence_against_ids": [
        "EV-001"
      ],
      "challenge": "尊重用户已保存这一说明",
      "would_disprove": "用户修正已保存说明"
    },
    {
      "id": "H-004",
      "status": "open",
      "statement": "到目标主页后因无新视频、慢加载误空或就绪判断失败而跳过，外层继续统计。",
      "evidence_for_ids": [
        "EV-004",
        "EV-005",
        "EV-006",
        "EV-007",
        "EV-010"
      ],
      "evidence_against_ids": [],
      "challenge": "查同次target_fetch/target_skip/target_engage与profile collect时间线",
      "would_disprove": "日志显示所有目标互动完成且统计按预期发生"
    }
  ],
  "causal_chain": {
    "first_wrong_step": null,
    "first_wrong_step_edge_id": null,
    "edges": []
  },
  "contradictions": [],
  "open_unknowns": [
    {
      "id": "U-001",
      "question": "同次运行点赞/关注各自原因、实际DOM和生效概率是什么？",
      "impact": "may-change-root-cause",
      "owner": "同次运行日志/浏览器观测",
      "next_step": "按同一参与账号和目标取target_like reason、target_follow状态与DOM快照"
    },
    {
      "id": "U-002",
      "question": "提前统计前是no_new_videos、空扫描、页面识别失败还是获取异常？",
      "impact": "may-change-repair",
      "owner": "同次target_fetch/target_skip/target_engage与统计日志",
      "next_step": "对齐同次时间线和处理水位，不把当前库状态当事故历史"
    },
    {
      "id": "U-003",
      "question": "现场运行构建是否为本地revision？",
      "impact": "may-change-root-cause",
      "owner": "客户端构建元数据",
      "next_step": "核对安装包与运行时构建身份"
    }
  ],
  "repair_handoff": {
    "readiness": "BLOCKED",
    "consumer": "$code-bugfix",
    "root_cause_claim_id": null,
    "repair_boundary": null,
    "regression_observable": null,
    "constraints": [
      "本轮用户要求检查并直接回答，不实施修复",
      "不得通过盲目重点击点赞/关注解决未知状态",
      "不得直接更改水位或删除处理历史"
    ],
    "risk_decisions": []
  }
}
```

## Diagnosis Summary

PARTIAL_EVIDENCE。确定本地代码有识别限制、点赞未完成仍推进处理水位、失败不汇总而进入统计的行为。现场具体分支未锁定。用户已保存配置，未保存假设已排除。

## Source Context

{"analysis_class": "non-trivial", "trivial_basis": null, "investigation_boundary": "多目标点赞/关注及进入统计的代码检查；排除用户已保存配置；合成命令不等同现场复现；本轮不修改生产代码", "repository_root": "E:\\YAOWU\\yangHao\\account-matrix", "code_revision": "58d05fff43fe1260ae06dbe1119188170e230baa", "providers_used": ["repository", "user", "local-command"]}

## Failure Object

{"trigger_input": "多个目标号依次互动", "state_environment": "用户Windows TikTok BitBrowser；配置已保存", "failing_signal": "第二目标未点赞但评论正常；未关注；部分运行到主页后直接统计登录账号", "expected_behavior": {"statement": "按已保存策略依次检查目标号并执行或明确跳过互动，完成后统计", "authority_evidence_ids": ["EV-001", "EV-008"]}, "actual_behavior": "用户报告互动缺失；本地代码存在与之兼容的识别跳过、水位过滤和静默完成路径", "affected_boundary": "TikTok target/engagement/target_page/runner", "nearby_objects_not_accepted": ["未保存配置已排除", "浅色心形截图不能证明computed fill", "可见Follow不证明概率命中或按钮已定位", "合成复现不是事故DOM证据"]}

## Evidence Ledger

EV-001 用户报告多个目标号中第二目标出现未点赞但评论正常、未关注，以及进入主页后直接统计登录账号；截图显示浅色心形和Follow按钮。用户明确说明配置已保存，排除未保存配置。标识均省略。 Anchor: 2026-12-04本轮两张用户截图及最新说明：我已经保存了配置，排除这个问题
EV-002 主页标题文本须与handle完全相等；关注定位最多上溯5层且要求距标题纵向小于200；点赞白色只允许纯白两种表达，其他心形颜色直接返回unknown。 Anchor: src/platforms/tiktok/target_page.py:47-96,145-197
EV-003 点赞找不到按钮、状态未知、命中测试失败时直接返回；评论单独按概率继续；没有针对未执行点赞的就绪轮询。 Anchor: src/platforms/tiktok/engagement.py:100-177,270-325
EV-004 逐目标遍历；历史关注和关注概率影响关注尝试；opened成功后即使liked=false也写target_engagements；状态未知的like_attempted=false不计like_failures且target_engage仍ok。 Anchor: src/platforms/tiktok/target.py:45-99,137-204
EV-005 关注记录只按本地表判断；水位取每账号每目标所有处理记录的最大video_id，不过滤liked/commented。 Anchor: src/core/runtime.py:439-489
EV-006 主页有标题即可就绪；获取视频最多四次扫描、三次800ms滚动等待，扫描到一个目标视频就返回，最终无链接返回空；关注点击后等待0.6至1.5秒只检查一次。 Anchor: src/platforms/tiktok/engagement.py:30-94
EV-007 目标流程返回后无条件summary.status=ok并collect_profile_after_task。 Anchor: src/platforms/tiktok/runner.py:338-353,478-493
EV-008 手册预期检查目标号新视频并按概率互动，按已处理最大video_id维护水位。 Anchor: docs/pc-product-user-manual-v1.md:563-592
EV-009 确定性本地探针：pressed=false配纯白心形返回False；半透明白、灰白、color(srgb 1 1 1)均None。标题为显示名而handle不同则profile_not_ready且无关注按钮。 Anchor: 本轮stdin Python probe: target_page.toggle_state and profile_title with synthetic snapshots
EV-010 内存SQLite和真实run_target_engagement：两个目标均返回opened=true、liked=false、like_attempted=false、commented=true后，统计2视频0赞0失败2评论；第二次相同视频均no_new_videos且无engage调用。全部获取异常时也只返回零计数。 Anchor: 本轮stdin Python probe: run_target_engagement with bounded synthetic dependencies and sqlite3 :memory:
EV-011 64项目标号单测通过；未修改生产代码。 Anchor: .runtime-build-venv/Scripts/python.exe -m unittest discover -s src -p test_tiktok_target*unit.py -q

## Claims

CL-001 本地点赞状态未知会不点击而继续评论；此类skip不计like_failures。 Evidence: EV-002,EV-003,EV-004,EV-009
CL-002 opened成功后点赞失败或跳过仍写处理记录并参与水位，下次相同视频不补赞；这是当前代码行为，是否改变水位语义需另行明确。 Evidence: EV-004,EV-005,EV-010
CL-003 当前目标全部跳过或获取失败可以返回零计数，外层仍标ok并立即进入登录账号统计。 Evidence: EV-004,EV-007,EV-010

## Hypotheses

H-001 open 现场点赞因状态或按钮定位/命中检查不通过而跳过，评论独立执行。
H-002 open 关注因标题/按钮定位、状态确认、本地历史或概率门槛未执行或未确认。
H-003 ruled-out 未保存表单导致此事故按旧配置执行。
H-004 open 到目标主页后因无新视频、慢加载误空或就绪判断失败而跳过，外层继续统计。

## Causal Chain

现场证据未闭合，不提交first wrong step。仅本地链：点赞状态未知→不点击但评论继续→opened成功即写处理记录→后续按最大video_id过滤→目标返回后runner无条件ok并统计。

## Contradictions

None observed。用户已排除未保存配置；不再用于事故解释。

## Open Unknowns

U-001 同次运行点赞/关注各自原因、实际DOM和生效概率是什么？ 按同一参与账号和目标取target_like reason、target_follow状态与DOM快照
U-002 提前统计前是no_new_videos、空扫描、页面识别失败还是获取异常？ 对齐同次时间线和处理水位，不把当前库状态当事故历史
U-003 现场运行构建是否为本地revision？ 核对安装包与运行时构建身份

## Repair Handoff

BLOCKED，根因未锁定；本轮不修改代码。候选验证方向：识别目标身份与当前视频控件、区分未尝试/动作失败/概率跳过、显式页面内容就绪与失败汇总；水位补偿语义需避免重复评论。
