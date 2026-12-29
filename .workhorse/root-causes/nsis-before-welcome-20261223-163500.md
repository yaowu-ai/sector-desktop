# Windows 安装器未显示欢迎页

## Machine Handoff

```json
{
  "schema_version": 1,
  "kind": "root-cause-report",
  "producer": "root-cause-analysis",
  "report_id": "nsis-before-welcome-20261223-163500",
  "created_at": "2026-12-23T16:35:00.314510+08:00",
  "status": "PARTIAL_EVIDENCE",
  "source_context": {
    "analysis_class": "non-trivial",
    "trivial_basis": null,
    "investigation_boundary": "Windows 安装器双击至首次出现欢迎页",
    "repository_root": "E:\\YAOWU\\yangHao\\account-matrix",
    "code_revision": "6ea191f09cdf463eb9655b98cc2a86a0c7fe51a8",
    "providers_used": [
      "user",
      "repository",
      "local-command"
    ]
  },
  "failure_object": {
    "trigger_input": "双击下载或接收的安装包",
    "state_environment": "故障电脑 Windows 版本及文件身份未知",
    "failing_signal": "安装向导完全没有出现",
    "expected_behavior": {
      "statement": "交互启动显示欢迎页",
      "authority_evidence_ids": [
        "EV-001",
        "EV-003"
      ]
    },
    "actual_behavior": "用户未看到向导",
    "affected_boundary": "Windows 启动至 NSIS 欢迎页",
    "nearby_objects_not_accepted": [
      "安装完成后主程序退出",
      "Python 运行时构建报错"
    ]
  },
  "evidence": [
    {
      "id": "EV-001",
      "kind": "user",
      "provider": "user",
      "summary": "用户双击收到或下载的 Windows 包，未见安装向导。用户说明打包使用最新提交。",
      "source_anchor": {
        "type": "user-statement",
        "ref": "本轮用户补充"
      },
      "captured_at": "2026-12-23T16:35:00.314510+08:00",
      "scope": "reported-instance",
      "same_failure_object": true,
      "same_causal_chain": false,
      "proves": [
        "用户双击收到或下载的 Windows 包，未见安装向导。用户说明打包使用最新提交。"
      ],
      "does_not_prove": [
        "进程是否启动及退出原因"
      ],
      "redacted": true
    },
    {
      "id": "EV-002",
      "kind": "source",
      "provider": "repository",
      "summary": "Windows 脚本构建 NSIS 包并将文件名前缀改为 sector。",
      "source_anchor": {
        "type": "file-line",
        "ref": "desktop-build.ps1:33",
        "path": "desktop-build.ps1",
        "content_sha256": "efed6b0a96de2a499094264a029f4c9dc13176be815ee2c568fd5181301f236a"
      },
      "captured_at": "2026-12-23T16:35:00.314510+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "proves": [
        "Windows 脚本构建 NSIS 包并将文件名前缀改为 sector。"
      ],
      "does_not_prove": [
        "用户收到包的字节内容"
      ],
      "redacted": true
    },
    {
      "id": "EV-003",
      "kind": "config",
      "provider": "repository",
      "summary": "重建包显示欢迎页。初始化读取启动参数及安装位置，WebView2 安装和运行主程序均发生在向导后续阶段。",
      "source_anchor": {
        "type": "file-line",
        "ref": ".runtime-test/nsis-6ea191f-check/desktop/src-tauri/target/release/nsis/x64/installer.nsi:164,407-415,467-536",
        "path": ".runtime-test/nsis-6ea191f-check/desktop/src-tauri/target/release/nsis/x64/installer.nsi",
        "content_sha256": "070a32dae2eefa1688ef059044d73502bb115959b47ac6034ef2e7a7ec5724df"
      },
      "captured_at": "2026-12-23T16:35:00.314510+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "proves": [
        "重建包显示欢迎页。初始化读取启动参数及安装位置，WebView2 安装和运行主程序均发生在向导后续阶段。"
      ],
      "does_not_prove": [
        "故障机上实际执行到哪一步"
      ],
      "redacted": true
    },
    {
      "id": "EV-004",
      "kind": "runtime",
      "provider": "local-command",
      "summary": "Windows 11 x64 从 6ea191f 隔离重建，版本 0.1.0，49458173 字节，未签名，7-Zip 测试 839 项通过。重建包 SHA256 为 b165a44f504e47777ec8c85f126bb09d7dcf3e5d055b64c865005e8b0d2d0b26。",
      "source_anchor": {
        "type": "command",
        "ref": "7z t + Get-AuthenticodeSignature + Get-FileHash on rebuilt sector_0.1.0_x64-setup.exe"
      },
      "captured_at": "2026-12-23T16:35:00.314510+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "proves": [
        "Windows 11 x64 从 6ea191f 隔离重建，版本 0.1.0，49458173 字节，未签名，7-Zip 测试 839 项通过。重建包 SHA256 为 b165a44f504e47777ec8c85f126bb09d7dcf3e5d055b64c865005e8b0d2d0b26。"
      ],
      "does_not_prove": [
        "分发原件的哈希及签名"
      ],
      "redacted": true
    },
    {
      "id": "EV-005",
      "kind": "runtime",
      "provider": "local-command",
      "summary": "重建包与 11 月 30 日旧包均在第 2、6、12 秒检测到星域安装对话框和控件，进程响应正常，随后主动关闭。",
      "source_anchor": {
        "type": "command",
        "ref": ".runtime-test/nsis-6ea191f-check/probe-wizard.ps1, hidden launch without arguments"
      },
      "captured_at": "2026-12-23T16:35:00.314510+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "proves": [
        "重建包与 11 月 30 日旧包均在第 2、6、12 秒检测到星域安装对话框和控件，进程响应正常，随后主动关闭。"
      ],
      "does_not_prove": [
        "故障电脑双击下载文件的结果或完整安装结果"
      ],
      "redacted": true
    },
    {
      "id": "EV-006",
      "kind": "runtime",
      "provider": "local-command",
      "summary": "本机近七天没有匹配的应用崩溃、Defender、代码完整性或 AppLocker 事件。",
      "source_anchor": {
        "type": "command",
        "ref": "Check-Installer.ps1 on local rebuild, last 7 days"
      },
      "captured_at": "2026-12-23T16:35:00.314510+08:00",
      "scope": "same-class",
      "same_failure_object": false,
      "same_causal_chain": false,
      "proves": [
        "本机近七天没有匹配的应用崩溃、Defender、代码完整性或 AppLocker 事件。"
      ],
      "does_not_prove": [
        "用户电脑是否拦截"
      ],
      "redacted": true
    }
  ],
  "claims": [
    {
      "id": "CL-001",
      "status": "observed",
      "statement": "本地重建的安装器可进入欢迎页并持续响应。",
      "evidence_ids": [
        "EV-004",
        "EV-005"
      ],
      "does_not_prove": [
        "分发包在故障电脑正常"
      ],
      "consumers": [
        "诊断范围"
      ]
    },
    {
      "id": "CL-002",
      "status": "inferred",
      "statement": "若故障包采用同一流程，主程序首次初始化不能解释欢迎页出现前退出。",
      "evidence_ids": [
        "EV-001",
        "EV-002",
        "EV-003"
      ],
      "does_not_prove": [
        "安装器退出原因"
      ],
      "consumers": [
        "故障阶段判断"
      ]
    }
  ],
  "hypotheses": [
    {
      "id": "H-001",
      "status": "open",
      "statement": "下载或转发的文件与分发原件不同",
      "evidence_for_ids": [],
      "evidence_against_ids": [],
      "challenge": "对比同一份发布原件及用户文件的 SHA256",
      "would_disprove": "两份摘要一致"
    },
    {
      "id": "H-002",
      "status": "open",
      "statement": "故障机阻止安装器执行",
      "evidence_for_ids": [],
      "evidence_against_ids": [],
      "challenge": "按文件名及时间核对本地应用控制和安全软件记录",
      "would_disprove": "同一尝试中有证据证明安装器已经进入向导且无策略终止"
    },
    {
      "id": "H-003",
      "status": "open",
      "statement": "安装器在故障机上异常退出",
      "evidence_for_ids": [],
      "evidence_against_ids": [],
      "challenge": "检查故障模块、异常码或退出码",
      "would_disprove": "故障发生在操作系统创建进程之前"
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
      "question": "受影响的文件与准确的分发原件是否相同？",
      "impact": "may-change-root-cause",
      "owner": "分发方与故障机用户",
      "next_step": "比较相同构建的两份文件的大小与 SHA256"
    },
    {
      "id": "U-002",
      "question": "是否实际创建了安装进程，有无拦截事件或异常码？",
      "impact": "may-change-root-cause",
      "owner": "故障机用户",
      "next_step": "核对双击时间、系统版本和事件，必要时记录进程退出码"
    }
  ],
  "repair_handoff": {
    "readiness": "BLOCKED",
    "consumer": "$code-bugfix",
    "root_cause_claim_id": null,
    "repair_boundary": null,
    "regression_observable": null,
    "constraints": [],
    "risk_decisions": []
  }
}
```

## Diagnosis Summary

本机未复现。缺少实际分发文件和故障电脑记录。PARTIAL_EVIDENCE。

## Source Context

6ea191f09cdf463eb9655b98cc2a86a0c7fe51a8，隔离重建，使用本机依赖和默认版本。运行时打包后在 PowerShell 7 单独完成自检和资源复制，再构建生产版。未使用用户下载的文件。

## Failure Object

双击后没有出现欢迎页。未验证用户电脑上是否创建进程。

## Evidence Ledger

EV-001 用户双击收到或下载的 Windows 包，未见安装向导。用户说明打包使用最新提交。

EV-002 Windows 脚本构建 NSIS 包并将文件名前缀改为 sector。

EV-003 重建包显示欢迎页。初始化读取启动参数及安装位置，WebView2 安装和运行主程序均发生在向导后续阶段。

EV-004 Windows 11 x64 从 6ea191f 隔离重建，版本 0.1.0，49458173 字节，未签名，7-Zip 测试 839 项通过。重建包 SHA256 为 b165a44f504e47777ec8c85f126bb09d7dcf3e5d055b64c865005e8b0d2d0b26。

EV-005 重建包与 11 月 30 日旧包均在第 2、6、12 秒检测到星域安装对话框和控件，进程响应正常，随后主动关闭。

EV-006 本机近七天没有匹配的应用崩溃、Defender、代码完整性或 AppLocker 事件。

## Claims

CL-001 本地重建的安装器可进入欢迎页并持续响应。

CL-002 若故障包采用同一流程，主程序首次初始化不能解释欢迎页出现前退出。

## Hypotheses

H-001 待核实。下载或转发的文件与分发原件不同。对比同一份发布原件及用户文件的 SHA256

H-002 待核实。故障机阻止安装器执行。按文件名及时间核对本地应用控制和安全软件记录

H-003 待核实。安装器在故障机上异常退出。检查故障模块、异常码或退出码

## Causal Chain

缺少故障机的启动记录，无法确定首个失败步骤。

## Contradictions

本机重建和用户下载包属于不同样本，结果可以同时成立。

## Open Unknowns

受影响的文件与准确的分发原件是否相同？比较相同构建的两份文件的大小与 SHA256

是否实际创建了安装进程，有无拦截事件或异常码？核对双击时间、系统版本和事件，必要时记录进程退出码

## Repair Handoff

BLOCKED。尚不能确定应修改的代码。
