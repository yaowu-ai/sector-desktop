import {
  Alert, Button, Card, Col, Descriptions, Form, Input, InputNumber, Modal,
  Popconfirm, Row, Select, Space, Switch, Table, Tag, Typography, message,
} from "antd";
import { Eye, Plus, Save } from "lucide-react";
import { useState } from "react";
import type { Account, KeywordGroup, KeywordWarmupSettings } from "../../../services/types";
import { runPlatformTask, saveKeywordWarmup } from "../services";

const defaults: KeywordWarmupSettings = {
  groups: [],
  keywords_per_session: [2, 4],
  videos_per_keyword: [3, 8],
  duration_minutes: [10, 20],
  like_probability: 0.35,
  follows_per_session: [0, 1],
  comment: { enabled: false, comments_per_session: [0, 1], min_video_comments: 100, probability: 0.2 },
};
const strategies = { random: "随机不重复", round_robin: "顺序轮询" };
type Params = Omit<KeywordWarmupSettings, "groups">;
type GroupDraft = Omit<KeywordGroup, "keywords"> & { keywords: string };
type Props = {
  running: boolean;
  onStarted: () => void;
  accounts: Account[];
  initial?: KeywordWarmupSettings | null;
  error?: string | null;
};

function words(text: string) {
  return Array.from(new Set(text.split(/\r?\n/).map(s => s.trim()).filter(Boolean)));
}

function GroupEditor({ group, groups, accounts, onApply, onClose }: {
  group?: KeywordGroup;
  groups: KeywordGroup[];
  accounts: Account[];
  onApply: (group: KeywordGroup) => void;
  onClose: () => void;
}) {
  const [form] = Form.useForm<GroupDraft>();
  const others = groups.filter(g => g.id !== group?.id);
  const options = accounts.map(account => {
    const owner = others.find(g => g.account_ids.includes(account.id));
    return {
      value: account.id,
      label: account.id + (owner ? " · 已绑定 " + owner.name : account.enabled ? "" : "（账号停用）"),
      disabled: Boolean(owner),
    };
  });
  return (
    <Modal title={group ? "编辑关键词组" : "新建关键词组"} open onCancel={onClose}
      okText="应用到配置" cancelText="取消" onOk={() => form.submit()}>
      <Form form={form} layout="vertical" initialValues={group
        ? { ...group, keywords: group.keywords.join("\n") }
        : { enabled: true, strategy: "random", account_ids: [] }}
        onFinish={values => onApply({
          ...values, id: group?.id ?? crypto.randomUUID(),
          name: values.name.trim(), keywords: words(values.keywords),
        })}>
        <Row gutter={16}>
          <Col span={18}>
            <Form.Item name="name" label="关键词组名称" rules={[
              { required: true, whitespace: true, message: "请输入关键词组名称" },
              { validator: (_, value) => others.some(g => g.name === value?.trim())
                ? Promise.reject(new Error("关键词组名称已存在")) : Promise.resolve() },
            ]}>
              <Input placeholder="e.g. Skincare" />
            </Form.Item>
          </Col>
          <Col span={6}>
            <Form.Item name="enabled" label="启用分组" valuePropName="checked"><Switch /></Form.Item>
          </Col>
        </Row>
        <Form.Item name="keywords" label="关键词" extra="每行一个同主题关键词，自动去除空行和重复项。"
          rules={[{ required: true, whitespace: true, message: "请输入关键词" }]}>
          <Input.TextArea rows={5} placeholder={"skincare\nfacial cleanser\nacne treatment"} />
        </Form.Item>
        <Form.Item name="strategy" label="选词策略" rules={[{ required: true }]}>
          <Select options={Object.entries(strategies).map(([value, label]) => ({ value, label }))} />
        </Form.Item>
        <Form.Item name="account_ids" label="绑定账号" extra="每个账号只能绑定一个组。换组前请先解除原绑定。">
          <Select mode="multiple" placeholder="选择一个或多个账号" options={options} optionFilterProp="label" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function RangeField({ name, label, min = 0, decimal = false }: {
  name: string[]; label: string; min?: number; decimal?: boolean;
}) {
  return (
    <Col xs={24} sm={12}>
      <Form.Item label={label} style={{ marginBottom: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {[0, 1].map(i => (
            <Form.Item key={i} name={[...name, i]} noStyle dependencies={i ? [[...name, 0]] : []} rules={[
              { required: true, message: "请填写范围" },
              { type: decimal ? "number" : "integer", min, message: "最小允许值为 " + min },
              ({ getFieldValue }) => ({
                validator: () => i === 1 && getFieldValue([...name, 0]) > getFieldValue([...name, 1])
                  ? Promise.reject(new Error("下限不能超过上限")) : Promise.resolve(),
              }),
            ]}>
              <InputNumber aria-label={label + (i ? "上限" : "下限")} min={min}
                precision={decimal ? 1 : 0} step={decimal ? 0.5 : 1} style={{ flex: 1, minWidth: 0 }}
                prefix={<Typography.Text type="secondary">{i ? "至" : "从"}</Typography.Text>}
                placeholder={i ? "上限" : "下限"} />
            </Form.Item>
          ))}
        </div>
      </Form.Item>
    </Col>
  );
}

function Probability({ name, label }: { name: string[]; label: string }) {
  return (
    <Col xs={24} sm={12}>
      <Form.Item name={name} label={label} rules={[
        { required: true, type: "number", min: 0, max: 1, message: "请填写 0 到 1 之间的概率" },
      ]}>
        <InputNumber min={0} max={1} precision={2} step={0.05} className="full-width" />
      </Form.Item>
    </Col>
  );
}

function range([low, high]: number[]) {
  return low === high ? String(low) : low + "～" + high;
}

export function KeywordWarmupPanel({ accounts, initial, error, running, onStarted }: Props) {
  const [form] = Form.useForm<Params>();
  const [saved, setSaved] = useState(initial ?? defaults);
  const [groups, setGroups] = useState(saved.groups);
  const [editing, setEditing] = useState<KeywordGroup | "new">();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState(false);
  const [starting, setStarting] = useState(false);
  const commentEnabled = Form.useWatch(["comment", "enabled"], form);
  if (error) return <Alert showIcon type="error" message="无法读取关键词配置" description={error} />;

  const updateGroups = (next: KeywordGroup[]) => {
    setGroups(next);
    setDirty(true);
    setEditing(undefined);
  };
  const save = async (params: Params) => {
    const payload = { ...params, groups };
    setSaving(true);
    try {
      await saveKeywordWarmup(payload);
      setSaved(payload);
      setDirty(false);
      message.success("关键词养号配置已保存");
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const runnable = accounts.filter(a => a.enabled);
  const profiles = selected.map(id => {
    const group = groups.find(g => g.account_ids.includes(id));
    const reason = !runnable.some(a => a.id === id) ? "账号不可用"
      : !group ? "未绑定关键词组" : !group.enabled ? "关键词组已停用"
      : !group.keywords.length ? "没有有效关键词" : "";
    return { id, group, reason };
  });
  const canPreview = !dirty && !saving && profiles.length > 0 && profiles.every(p => !p.reason);
  const comment = saved.comment;
  const start = async () => {
    if (!canPreview || starting || running) return;
    setStarting(true);
    try {
      await runPlatformTask({
        platform: "tiktok", taskType: "keyword", keywordSettings: saved,
        accountIds: selected, mode: selected.length === 1 ? "single" : "selected",
      });
      setPreview(false);
      onStarted();
      message.success("关键词养号任务已启动");
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  return (
    <Space direction="vertical" size={16} className="full-width">
      <Card title="账号关键词画像" extra={
        <Space wrap>
          {dirty && <Tag color="orange">未保存</Tag>}
          <Button icon={<Plus size={16} />} disabled={saving} onClick={() => setEditing("new")}>新建关键词组</Button>
          <Button type="primary" icon={<Save size={16} />} loading={saving} disabled={!dirty}
            onClick={() => form.submit()}>保存配置</Button>
        </Space>
      }>
        <Table<KeywordGroup> size="small" rowKey="id" dataSource={groups} pagination={false}
          scroll={{ x: 710 }} locale={{ emptyText: "新建关键词组并绑定账号，确定每个账号的搜索范围。" }}
          columns={[
            { title: "关键词组", dataIndex: "name", width: 145, render: (name, g) =>
              <Space wrap>{name}{!g.enabled && <Tag>已停用</Tag>}</Space> },
            { title: "关键词", render: (_, g) =>
              <Typography.Text ellipsis={{ tooltip: g.keywords.join("、") }} style={{ maxWidth: 260 }}>
                {g.keywords.length} 个 · {g.keywords.join("、")}
              </Typography.Text> },
            { title: "选词策略", width: 115, render: (_, g) => strategies[g.strategy] },
            { title: "绑定账号", render: (_, g) => g.account_ids.join("、") || "未绑定" },
            { title: "操作", width: 120, render: (_, g) => <Space>
              <Button type="link" size="small" disabled={saving} onClick={() => setEditing(g)}>编辑</Button>
              <Popconfirm title="删除该组并解除所有账号绑定？" okText="删除" cancelText="取消"
                onConfirm={() => updateGroups(groups.filter(item => item.id !== g.id))}>
                <Button type="link" size="small" disabled={saving}>
                  <Typography.Text type="danger" disabled={saving}>删除</Typography.Text>
                </Button>
              </Popconfirm>
            </Space> },
          ]} />
      </Card>
      <Row gutter={[16, 16]}>
        <Col xs={24} xl={14}>
          <Card title="关键词养号参数">
            <Form form={form} layout="vertical" requiredMark={false} initialValues={saved}
              disabled={saving} onValuesChange={() => setDirty(true)} onFinish={save}>
              <Row gutter={16}>
                <RangeField name={["keywords_per_session"]} label="每次搜索词数" min={1} />
                <RangeField name={["videos_per_keyword"]} label="每词观看量（条）" min={1} />
                <RangeField name={["duration_minutes"]} label="任务时长（分钟）" min={0.1} decimal />
                <RangeField name={["follows_per_session"]} label="每次关注数量" />
                <Probability name={["like_probability"]} label="点赞概率" />
                <Col xs={24} sm={12}>
                  <Form.Item label="评论开关" name={["comment", "enabled"]} valuePropName="checked">
                    <Switch checkedChildren="开启" unCheckedChildren="关闭" />
                  </Form.Item>
                </Col>
              </Row>
              <div hidden={!commentEnabled}>
                <Row gutter={16}>
                  <RangeField name={["comment", "comments_per_session"]} label="每次评论数量" />
                  <Probability name={["comment", "probability"]} label="评论概率" />
                  <Col xs={24} sm={12}>
                    <Form.Item label="评论数门槛" name={["comment", "min_video_comments"]}
                      rules={[{ required: true, type: "integer", min: 0, message: "请填写非负整数" }]}>
                      <InputNumber min={0} precision={0} className="full-width" />
                    </Form.Item>
                  </Col>
                </Row>
                <Typography.Text type="secondary">沿用通用评论池和 AI 评论配置。</Typography.Text>
              </div>
            </Form>
          </Card>
        </Col>
        <Col xs={24} xl={10}>
          <Card title="执行账号">
            <Space direction="vertical" size={16} className="full-width">
              <Select mode="multiple" className="full-width" placeholder="选择执行账号"
                value={selected} onChange={setSelected} allowClear options={runnable.map(a => ({ value: a.id, label: a.id }))} />
              {profiles.map(p => <div key={p.id}>
                <Typography.Text strong>{p.id}</Typography.Text>{" · "}
                {p.reason ? <Typography.Text type="danger">{p.reason}</Typography.Text>
                  : p.group?.name + " · " + p.group?.keywords.length + " 个关键词"}
              </div>)}
              <Typography.Text type="secondary">
                {dirty ? "保存配置后可预览任务。" : "预览并确认后，将依次启动所选账号。"}
              </Typography.Text>
              <Button type="primary" icon={<Eye size={16} />} disabled={!canPreview}
                onClick={() => setPreview(true)}>预览任务</Button>
            </Space>
          </Card>
        </Col>
      </Row>
      {editing && <GroupEditor group={editing === "new" ? undefined : editing}
        groups={groups} accounts={accounts} onClose={() => setEditing(undefined)}
        onApply={g => updateGroups(editing === "new" ? [...groups, g] : groups.map(item => item.id === g.id ? g : item))} />}
      <Modal title="关键词养号任务预览" open={preview && canPreview} onCancel={() => !starting && setPreview(false)}
        okText={running ? "已有任务运行中" : "确认启动"} cancelText="取消" confirmLoading={starting}
        okButtonProps={{ disabled: running }} onOk={start}>
        <Descriptions bordered size="small" column={1}>
          {profiles.map(({ id, group }) => group && <Descriptions.Item key={id} label={id}>
            {group.name} · {group.keywords.length} 个可用词 · {strategies[group.strategy]}
            <br />本次搜索 {range(saved.keywords_per_session.map(n => Math.min(n, group.keywords.length)))} 个词
            <br />{group.keywords.join("、")}
          </Descriptions.Item>)}
          <Descriptions.Item label="每词观看">{range(saved.videos_per_keyword)} 条</Descriptions.Item>
          <Descriptions.Item label="任务时长">{range(saved.duration_minutes)} 分钟</Descriptions.Item>
          <Descriptions.Item label="点赞与关注">点赞 {Math.round(saved.like_probability * 100)}%，关注 {range(saved.follows_per_session)} 个</Descriptions.Item>
          <Descriptions.Item label="评论">{comment.enabled
            ? range(comment.comments_per_session) + " 条，概率 " + Math.round(comment.probability * 100) + "%，评论数门槛 " + comment.min_video_comments
            : "关闭"}</Descriptions.Item>
        </Descriptions>
        <Alert type="warning" showIcon style={{ marginTop: 12 }}
          message="确认后将打开真实账号浏览器，执行搜索、观看及已配置的互动。" />
      </Modal>
    </Space>
  );
}
