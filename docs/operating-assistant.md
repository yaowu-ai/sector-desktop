# 桌面运营助手（技术人员内测）

顶部「运营助手」打开独立右侧抽屉。仅技术人员角色、TikTok 工作台显示。默认可查询本机保留的全部执行记录与 Session 日志历史数据，无预选时间窗口或31天跨度限制；只有问题明确指定时间（如“最近一天”）时才按时间筛选。可直接在问题中指定账号和执行状态，无需先填写筛选表单。

执行记录、Session 日志和统计报表的「分析当前结果」会带入页面明确选择的时间和账号；页面为全部时间或未选择时间时，保持全部可用历史。带入的条件会展示，并可点击「查询全部数据」清除。每条回答展示实际使用的工具依据范围，追问可以沿用上一轮的实际范围。复用旧查询时保留原范围、证据和采集时间，并明确标注「引用上轮查询结果，未重新查询」。

支持执行记录概览、错误数量与占比、逐条明细、Session 日志检索、时间对比及连续追问。四类执行来源为动作记录、视频明细、目标互动、目标关注。指标来自本地查询；证据按钮打开原页面并读取对应执行或日志片段。对话在当前应用会话内保留，切页、关窗重开不清空；退出或切换产品用户会清除。Shift+Enter换行，Enter发送，停止按钮只取消当前问答。

回答使用 Markdown 排版，支持标题、加粗、列表、表格、引用和代码块，宽表格可横向滚动。外部链接点击后通过系统浏览器打开；原始 HTML 不执行，远程图片仅显示说明文字。

## 分析与回答

新版桌面端先以 `analysisOnly: true` 调用 `/api/desktop/assistant/turn`，根据问题查询固定只读工具。同一工具步骤从查询中更新为完成或部分数据，不重复追加“查询中”和“查询完成”两条。查询和证据校验结束后，过程卡片收起为“分析完成”，再调用 `/api/desktop/assistant/answer` 接收真实SSE正文片段；正文不等待整段生成完毕才显示。旧版JSON调用保持兼容。

停止回答会中止当前请求，保留已显示的部分正文并标注未完整；失败或停止的结果不进入后续模型历史。重试更新当前问题对应的回复，不再插入相同提问。用户向上查看时暂停自动滚动，回到底部继续跟随。

“查看依据”默认收起并显示去重后的返回条数；展开预览最多5条，完整详情每页10条，可滚动、翻页并跳转到原记录。覆盖缺口保持在正文旁边可见。引用条数只代表本次工具已返回的依据，并不代表全部历史记录数。

上线时需先发布支持 `/assistant/answer` 的服务端，再更新桌面端。接口已设置 `text/event-stream`、`Cache-Control: no-cache, no-transform` 与 `X-Accel-Buffering: no`；网关也应允许流式响应，不做完整响应缓冲。最终线上首字延迟需部署后确认，本地受控流测试不等于线上网关验收。

## 部署与接口

需先发布新的 h-sector 服务端，再发布桌面版本。新版通过 evidenceVersion=2 声明8个工具能力；旧桌面未声明时服务端仍只提供原有4个工具。本次查询升级不需要重新构建 Python runtime。接口为 `POST /api/desktop/assistant/turn`，沿用已注入的 `AI_COMMENT_*` 供应商、模型与凭据配置，但使用独立提示词、接口、并发和Redis限流。每轮重新校验数据库最新 `users.role=1` 及有效订阅、所属设备和授权；不要求AI评论套餐开关，也不占用AI评论或任务次数额度。普通客户不能通过直接请求绕过角色限制。

保留原有 `get_warmup_summary`、`list_warmup_runs`、`get_run_details`、`search_execution_logs`；新增 `list_execution_records`、`summarize_execution_records`、`get_execution_record`、`get_execution_log_details`。日期筛选成对可选，省略表示全部可用历史；提供日期时必须有效且结束晚于开始，不限制跨度。工具在本地读取固定数据来源，无浏览器、任务启动/停止、配置或任意SQL能力。查询结果经过脱敏和大小限制后交给服务端。模型请求25秒、本地分析循环120秒上限；每问最多3次规划模型请求、1次最终回答（共最多4次模型请求）及6次本地工具调用。相同工具与规范化参数不重复读取，达到预算或重复查询时停止采集并用已有依据回答；模型失败不自动重试，仅用户手动重试才开始新问答预算。读取条数、字节、并发及处理时限仍受保护，达到上限时明确说明覆盖缺口。停止、异常及失败不会更改既有任务状态。

## 完整依据与费用边界

执行记录查询直接读取本机 SQLite 的 `action_log`、`fyp_video_views`、`target_engagements`、`target_follows` 全部保留行，不继承页面500条上限。每页返回 `nextCursor/hasMore`；按记录ID读取全部字段，长内容用 `nextOffset/contentOffset` 分块续读。快照最大rowid排除分页途中新增行；源记录更新或清理后应重新查询。

错误占比调用 `summarize_execution_records`，默认按动作类型，也可按原始错误文本分组。界面“错误”对应 `recordStatus=error`；`errors`包含`error/fail/failed`，必须说明口径。完整筛选范围的 `total/denominator` 与每组数量/占比在只读事务内计算，不受明细页大小影响。分组仍可能分页：`countsComplete`表示分母已完整计算，`hasMore`表示分组/明细尚未全部展示。按原始文本分组并不等于按已证实根因分类。

Session 从当前和全部保留轮转文件的开头检索，移除30条总上限和大文件只读尾段的盲区。每次读取仍有字节、时间与输出预算，达到预算返回可继续的游标；单行长日志可单独分块读取。日志清空、删除或不可读会明确报错，不能以缺失结果声称没有执行。

“所有数据可查询”表示每条保留数据可按来源、范围、标识与分页访问，不代表一次把所有历史都发给模型。统计优先用本地聚合，明细按需读取，避免模型为计算分母反复翻页。

## 数据口径与兼容

新版本在本地数据目录追加 `assistant-runs.jsonl` 与有界轮转文件，独立记录运行和FYP阶段。FYP完成后目标互动失败，仍保留FYP完成事实。旁路记录故障不改变任务返回、异常与清理。原动作表、既有统计和原日志保持原语义。

普通养号任务数按运行开始时间，只根据仍保留的运行/阶段证据统计；动作数按各自动作记录时间，另从 `action_log` 和 `action_stats_archive` 汇总。两者可能覆盖不同历史，不能据此推算完整历史任务成功率。未有结束证据不等于仍在运行。历史未记录运行ID、日志已清理、读取达到上限时，回答及卡片会明确提示。日志与运行之间仍可能仅按账号、时间范围关联，不承诺精确因果。

## 本地验证

- 桌面端：`node tests/assistant_controller.test.cjs`、`node tests/assistant_panel.test.cjs`、`node node_modules/typescript/bin/tsc --noEmit`。
- Python：在仓库根设置 `PYTHONPATH=src`，运行 `python -m unittest test_assistant_events_unit`；使用隔离的测试数据目录。
- 原生端：`cargo test --manifest-path desktop/src-tauri/Cargo.toml commands::assistant::tests`。
- 服务端：分别运行 `node --import tsx --test --experimental-test-isolation=none tests/desktop-assistant.test.ts` 和 `node --import tsx --test --experimental-test-isolation=none tests/assistant-rate-limit.test.ts`，另运行权限、统计、AI评论回归。单进程模式下分文件执行，以隔离各测试文件的fixture钩子。

这些本地测试只mock外部模型/鉴权存储边界，真实执行查询、控制器、DTO、组件及记录器逻辑；不代表新接口已经部署或真实模型验收已经完成。
