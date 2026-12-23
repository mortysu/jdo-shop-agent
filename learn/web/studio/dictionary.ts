export type Kind = "action" | "step";
export const technologies = ["API", "DOM", "GUI"] as const;
export type Tech = typeof technologies[number];
export interface Method {
  id: string;
  name: string;
  tech: Tech;
  params: Record<string, unknown>;
}
export interface Entry {
  id: string;
  kind: Kind;
  name: string;
  tags: string[];
  methods: Method[];
  primary: string;
  need: string[];
  guards?: string[];
  give: string[];
  remedy: string;
  steps: string[];
  business: string;
}
export interface Draft {
  order: string[];
  steps: Record<string, string[]>;
  choices: Record<string, string>;
}
export interface Library {
  entries: Entry[];
  draft?: Draft;
  notes: Record<string, string>;
  plan?: { host: string; goal: string };
}

export function method(tech: Tech, name: string, id = crypto.randomUUID() as string): Method {
  const params = tech === "API" ? { url: "", method: "GET", input: {}, output: {} }
    : tech === "DOM" ? { page: "", selector: "", script: "", params: {} }
      : { control: "", bounds: null, screen: null, model: "" };
  return { tech, name, id, params };
}

function entry(id: string, name: string, tags: string, need: string, give: string, remedy: string,
  options: [Tech, string][], children = "", business = ""): Entry {
  const methods = options.map(([tech, title], i) => method(tech, title, `${id}-${i}`));
  const steps = children.split(" ").filter(Boolean);
  return { id, name, tags: tags.split(" "), methods, steps, business, remedy,
    need: need.split(" ").filter(Boolean), give: give.split(" ").filter(Boolean),
    kind: steps.length ? "action" : "step", primary: steps.length ? "" : methods[0].id };
}

export function template(reservation: boolean): Entry[] {
  const noun = reservation ? "服务" : "商品";
  return [
    entry("home", "打开主页", "导航 主页 入口", "站点地址", "主页就绪", "核对入口地址",
      [["GUI","浏览器打开主页"],["DOM","加载首页文档"]], "launch ready"),
    entry("search", `搜索${noun}`, "搜索 主页 列表页", "主页就绪 搜索词", "列表页就绪 列表页地址", "关闭活动弹窗并复验",
      [["DOM","表单提交并读取列表"],["API","按关键词查询列表"],["GUI","页面搜索流程"]], "locate focus type readback find click verify"),
    entry("list", `提取${noun}列表`, "列表页 提取 筛选", "列表页就绪 列表页地址", "目标条目", "等待列表加载或回到搜索",
      [["DOM","遍历列表卡片"],["API","读取分页数据"]], "extract choose"),
    entry("detail", "查看详情", "详情页 读取 验证", "目标条目", "详情字段", "重新选择目标条目",
      [["API","按条目编号查详情"],["GUI","打开并回读详情"]], "open read"),
    entry("launch","打开站点","主页 导航 入口","站点地址","已加载页面","检查页面入口", [["GUI","打开网址"],["DOM","导航到页面"]],"","S1"),
    entry("ready","确认主页","主页 验证 等待","已加载页面","主页就绪","等待主页关键元素", [["GUI","主页视觉断言"],["DOM","检测主页元素"]],"","S1"),
    entry("locate","定位搜索框","主页 定位 输入框 搜索","主页就绪","搜索框位置","等待搜索框显示", [["DOM","查找输入框"],["GUI","视觉定位输入框"]],"","S2"),
    entry("focus","聚焦搜索框","主页 聚焦 输入框 搜索","搜索框位置","搜索框已聚焦","确认输入框可以编辑并重新获取焦点",
      [["GUI","点击输入区域"],["DOM","调用控件聚焦"]],"","S3"),
    entry("type","输入关键词","主页 输入 输入框 搜索","搜索框已聚焦 搜索词","已输入关键词","核实焦点和输入方式",
      [["GUI","粘贴关键词"],["DOM","写入并触发输入事件"]],"","S4"),
    entry("readback","回读关键词","主页 输入框 回读 验证","已输入关键词 搜索词","回读一致","检查焦点并重新输入，仍不一致则暂停",
      [["DOM","比对输入框当前值"],["GUI","识别框内文字"]],"","S5"),
    entry("find","定位搜索按钮","主页 定位 按钮 搜索","回读一致","按钮矩形","重新检测页面布局",
      [["DOM","选择器定位"],["GUI","坐标换算"],["GUI","模板匹配"],["GUI","视觉模型"]],"","S6"),
    { ...entry("click","点击搜索按钮","主页 点击 按钮 搜索","回读一致 按钮矩形","已提交搜索","若被遮挡，关闭已识别弹窗，重新定位并复验",
      [["GUI","控件中心点击"],["DOM","触发按钮点击"]],"","S6"), guards:["按钮无遮挡"] },
    entry("verify","验证列表页","列表页 验证 等待","已提交搜索","列表页就绪 列表页地址","等待列表更新，检查搜索词",
      [["DOM","确认结果容器"],["GUI","列表视觉断言"]],"","S7"),
    entry("extract","读取列表","列表页 读取 卡片","列表页就绪 列表页地址","候选条目","校验卡片选择器",
      [["DOM","提取卡片字段"],["API","解析列表响应"]],"","S8"),
    entry("choose","选择目标","列表页 筛选 卡片","候选条目","目标条目","核对条目名称和条件", [["DOM","按字段筛选"],["GUI","识别目标卡片"]],"","S8"),
    entry("open","进入详情","详情页 导航 条目","目标条目","详情内容","回到列表重新定位", [["API","请求详情"],["GUI","点开条目"]],"","S9"),
    entry("read","验证详情","详情页 验证 字段","详情内容","详情字段","确认目标与详情一致", [["API","校验响应字段"],["DOM","读取详情字段"]],"","S10"),
  ];
}

export function storageKey(source: string, site: string): string {
  return `jdo.learn.studio.v1:${source}:${site}`;
}

export function validate(item: Entry): void {
  if (!item.name.trim() || !item.tags.length || !item.methods.length) throw new Error("请填写名称，并保留至少一个标签和一种方法。");
  if (item.methods.some(m => !m.name.trim() || !technologies.includes(m.tech) ||
    !m.params || Array.isArray(m.params) || typeof m.params !== "object")) throw new Error("方法需要名称、技术类型和 JSON 参数对象。");
  const names = new Set(item.methods.map(m => m.tech + ":" + m.name.trim().toLowerCase()));
  if (names.size !== item.methods.length) throw new Error("同一对象下，技术类型和方法名称不能同时重复。");
  if ((item.kind === "step" || item.primary) && !item.methods.some(m => m.id === item.primary)) throw new Error("请为当前对象选择默认方法。");
}

export function readLibrary(key: string, reservation: boolean): Library {
  const raw = localStorage.getItem(key);
  if (!raw) return { entries: template(reservation), notes: {} };
  const lib: Library = JSON.parse(raw);
  lib.entries.forEach(validate);
  return lib;
}

export function makeDraft(entries: Entry[]): Draft {
  const actions = entries.filter(item => item.kind === "action");
  return { order: actions.map(a => a.id), steps: Object.fromEntries(actions.map(a => [a.id, [...a.steps]])), choices: {} };
}

export function resolveMethod(item: Entry, draft?: Draft, action?: string): Method | undefined {
  const id = draft?.choices[action ? action + "/" + item.id : item.id] ?? item.primary;
  return item.methods.find(m => m.id === id);
}

export function checkDraft(entries: Entry[], draft: Draft): string[] {
  const known = new Set(["站点地址","搜索词"]);
  const errors: string[] = [];
  const find = (id: string) => entries.find(e => e.id === id);
  for (const id of draft.order) {
    const action = find(id);
    if (!action) { errors.push("动作引用已失效"); continue; }
    const before = errors.length;
    const inputs = new Set(action.need.filter(n => known.has(n)));
    const missing = action.need.filter(n => !inputs.has(n));
    if (missing.length) errors.push(`${action.name} 缺少 ${missing.join("、")}`);
    if (draft.choices[id] ?? action.primary) {
      if (!resolveMethod(action, draft)) errors.push(`${action.name} 的方法已失效`);
    } else {
      for (const step of draft.steps[id]) {
        const item = find(step);
        if (!item || !resolveMethod(item, draft, id)) { errors.push("步骤或其方法已失效"); continue; }
        const absent = item.need.filter(n => !inputs.has(n));
        if (absent.length) errors.push(`${item.name} 缺少 ${absent.join("、")}`);
        else item.give.forEach(n => inputs.add(n));
      }
      const outputs = action.give.filter(n => !inputs.has(n));
      if (outputs.length) errors.push(`${action.name} 缺少输出 ${outputs.join("、")}`);
    }
    if (before === errors.length) action.give.forEach(n => known.add(n));
  }
  return errors;
}
