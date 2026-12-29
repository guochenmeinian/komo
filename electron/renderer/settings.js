import { createAiPage } from "./ai-page.js";
import { appMark } from "./app-marks.js";
import { briefPage } from "./brief.js";
import { skillsPage } from "./skills.js";
import { readMcpPaste } from "./mcp-paste.js";

// 设置：照 OpenMausBot 的 SettingsWindow / SettingsPrimitives 做（Apache-2.0）。
// 一张 920×720 的纸，左边 220px 导航，右边一页；页里是「小标题 + 卡片 + 行」。
// AI 页管账号、登录和 API 服务；MCP 页增删改 MCP 服务；外观、通知、关于。

const PAGES = [
  { id:"personal",label:"个人资料与记忆",icon:"brain",keywords:"用户 偏好 个性化 用户信息 记忆 管理 memory hindsight" },
  { id: "ai", label: "AI", icon: "sparkle", keywords: "模型 接口 key pi codex claude chatgpt openai 登录 账号 api coding agent" },
  { id: "mcp", label: "MCP 与应用", icon: "puzzle", keywords: "mcp 服务 工具 连接 应用 server" },
  { id: "brief", label: "每日简报", icon: "calendar-clock", keywords: "简报 早报 每天 来源 日程 邮件 brief" },
  { id: "skills", label: "技能", icon: "book", keywords: "技能 学习 步骤 做法 skill" },
  { id: "appearance", label: "外观", icon: "contrast", keywords: "主题 深色 浅色 颜色" },
  { id: "notifications", label: "通知", icon: "bell", keywords: "通知 提醒 定时任务" },
  { id: "about", label: "快捷键与关于", icon: "help", keywords: "快捷键 关于 版本 langfuse 工作区" },
];

export function createSettings(ctx) {
  const { desktop, icon, el, snapshot, toast, appearance, notifications, platform } = ctx;
  const frame = document.getElementById("settings");
  const nav = document.getElementById("settingsNav");
  const body = document.getElementById("settingsBody");
  const search = document.getElementById("settingsSearch");
  let page = "ai";
  let opener = null;
  // 每页自己的临时状态，换页/重画时不丢
  const ui = {
    mcpEditor: null, mcpBusy: null, mcpError: null, mcpNotice: null, mcpProbe: {}, mcpShowTools: {}, mcpConfirmOut: null, githubCode: null, googleForm: null,
  };

  async function call(action, ...args) {
    const result = await desktop[action](...args);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }

  // ── 小零件 ───────────────────────────────────────────────────
  const button = (text, kind = "secondary", onClick) => {
    const b = el("button", `s-btn ${kind}`, text);
    b.type = "button";
    if (onClick) b.onclick = onClick;
    return b;
  };
  function switchEl(on, onChange, label) {
    const b = el("button", "s-switch");
    b.type = "button";
    b.setAttribute("role", "switch");
    b.setAttribute("aria-checked", String(on));
    if (label) b.setAttribute("aria-label", label);
    b.append(el("span"));
    b.onclick = () => onChange(!on);
    return b;
  }
  function group(title, description, actions) {
    const section = el("section", "s-group");
    const head = el("div", "s-group-head");
    const line = el("div", "s-group-line");
    line.append(el("h3", null, title));
    if (actions) { const a = el("div", "s-group-actions"); a.append(...[actions].flat()); line.append(a); }
    head.append(line);
    if (description) head.append(el("p", null, description));
    section.append(head);
    return section;
  }
  const card = (...rows) => { const c = el("div", "s-card"); c.append(...rows); return c; };
  function row({ title, sub, lead, control, message, cls = "" }) {
    const r = el("div", `s-row ${cls}`.trim());
    if (lead) { const l = el("span", "s-lead"); l.append(lead); r.append(l); }
    const text = el("div", "s-text");
    const t = el("div", "s-title"); t.append(title); text.append(t);
    if (sub) { const s = el("div", "s-sub"); s.append(sub); text.append(s); }
    if (message) text.append(message);
    r.append(text);
    if (control) { const c = el("div", "s-control"); c.append(...[control].flat()); r.append(c); }
    return r;
  }
  function status(state, text) {
    const s = el("span", `s-status ${state}`);
    if (state !== "none") s.append(el("i"));
    s.append(text);
    return s;
  }
  function field(label, input, hint) {
    const f = el("label", "s-field");
    f.append(el("span", "s-field-label", label), input);
    if (hint) f.append(el("span", "s-field-hint", hint));
    return f;
  }
  function textInput(value, placeholder, type = "text") {
    const i = el("input", "s-input");
    i.type = type; i.value = value ?? ""; i.placeholder = placeholder ?? "";
    i.spellcheck = false; i.autocomplete = "off";
    return i;
  }
  function banner(kind, text) { return el("div", `s-banner ${kind}`, text); }
  async function copy(text, buttonEl) {
    try {
      await navigator.clipboard.writeText(text);
      const old = buttonEl.textContent;
      buttonEl.textContent = "已复制";
      setTimeout(() => { buttonEl.textContent = old; }, 1400);
    } catch { toast("没能复制，请手动选中"); }
  }

  // ── 导航 ─────────────────────────────────────────────────────
  function renderNav() {
    const q = search.value.trim().toLowerCase();
    nav.replaceChildren();
    const head = el("div", "s-identity");
    head.append(el("span", "profile-avatar"), (() => { const t = el("span"); t.append(el("b", null, "Komo"), el("small", null, "本机")); return t; })());
    nav.append(head);
    const shown = PAGES.filter((p) => !q || p.label.toLowerCase().includes(q) || p.keywords.includes(q));
    for (const p of shown) {
      const b = el("button", `s-nav-item${p.id === page ? " on" : ""}`);
      b.type = "button";
      b.dataset.label = p.label;
      const ic = el("span", "s-nav-icon"); ic.append(icon(p.icon, 16));
      b.append(ic, el("span", "s-nav-label", p.label));
      const dot = attention(p.id);
      if (dot) b.append(el("span", `s-nav-dot ${dot}`));
      if (p.id === page) b.setAttribute("aria-current", "page");
      b.onclick = () => { page = p.id; render(); };
      nav.append(b);
    }
    if (!shown.length) nav.append(el("div", "s-nav-empty", "没有找到"));
  }
  function attention(id) {
    const S = snapshot();
    if (!S) return null;
    if (id === "ai" && S.engines?.find((e) => e.id === S.engine && !e.available)) return "warning";
    if (id === "mcp" && S.mcp?.some((m) => m.status === "failed")) return "warning";
    return null;
  }

  function pageHead(title, scope) {
    const h = el("header", "s-page-head");
    h.append(el("h2", null, title));
    if (scope) h.append(el("p", null, scope));
    return h;
  }

  // ── AI：在 ai-page.js ─────────────────────────────────────────
  const ai = createAiPage({ el, icon, button, group, card, row, status, field, textInput, banner, copy, call, toast, snapshot, render: () => render() });
  const aiPage = (S) => [pageHead("AI"), ...ai.page(S)];

  // ── MCP：照 OpenMausBot 的 McpServersPanel + McpServerEditor ──────────────
  // 一张张服务卡片：图标、名字、开/关、命令或网址、存了哪些密钥；右边 测试 / 编辑 / 删除 / 开关。
  // 加服务：一个框粘贴链接或安装命令，认出来就只问缺的值；「编辑详情」里才是完整表单。
  let rowIds = 0;
  const secretRow = (row = { name: "", value: "" }) => ({ id: ++rowIds, ...row });
  const savedRows = (keys) => keys.length ? keys.map((name) => secretRow({ name, value: "", saved: true })) : [secretRow()];
  const pastedRows = (list) => list.length ? list.map((item) => secretRow({ ...item })) : [secretRow()];
  const emptyDraft = () => ({ name: "", transport: "remote", command: "", args: "", env: [secretRow()], type: "http", url: "", headers: [secretRow()] });
  const draftFor = (m) => m.transport === "remote"
    ? { ...emptyDraft(), name: m.name, type: m.type, url: m.url, headers: savedRows(m.headerKeys) }
    : { ...emptyDraft(), name: m.name, transport: "stdio", command: m.command, args: m.args.join("\n"), env: savedRows(m.envKeys) };
  const draftFromPaste = (p) => p.transport === "remote"
    ? { ...emptyDraft(), name: p.name, type: p.type, url: p.url, urlGap: p.urlGap, headers: pastedRows(p.headers) }
    : { ...emptyDraft(), name: p.name, transport: "stdio", command: p.command, args: p.args.join("\n"), env: pastedRows(p.env) };
  /** 变量那一段换成粘进来的真值：「Bearer $TOKEN」存成「Bearer 」+ 粘的值 */
  function rowValue(row) {
    const typed = row.value.trim();
    if (!row.gap || !typed) return row.value;
    const { before, after } = row.gap;
    if (before.trim() && typed.toLowerCase().startsWith(before.trim().toLowerCase())) return typed;
    return `${before}${typed}${after}`;
  }
  const gapHint = (gap) => gap.kind === "variable" ? `在这里粘贴 ${gap.names.join("、")} 的真值：命令里用的是你终端里的变量。` : `在这里粘贴你真正的 ${gap.names.join("、")}：给你的命令里只是个占位。`;
  const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/, HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;
  /** 表单里的一个服务变成发给后端的东西；出错只说哪一行，不带值 */
  function draftInput(d) {
    const rows = (list, kind) => {
      const out = {};
      for (const row of list) {
        const name = row.name.trim();
        const value = kind === "header" ? rowValue(row).trim() : rowValue(row);
        if (!name && !value) continue;
        if (!name) throw new Error("每个值都要有名字，或者删掉这一行");
        if (!(kind === "header" ? HEADER_NAME : ENV_NAME).test(name)) throw new Error(`「${name}」不是合法的${kind === "header" ? " header 名" : "环境变量名"}`);
        if (name in out) throw new Error(`「${name}」写了不止一次`);
        if (!value && !row.saved) throw new Error(`请填写 ${name}，或者删掉它`);
        out[name] = value;
      }
      return out;
    };
    const name = d.name.trim();
    if (d.transport === "remote") {
      if (!name || !/^https?:\/\/\S+$/i.test(d.url.trim())) throw new Error("请填写服务名，和完整的 http:// 或 https:// 地址");
      return { name, input: { transport: "remote", url: d.url.trim(), type: d.type, headers: rows(d.headers, "header") } };
    }
    if (!name || !d.command.trim()) throw new Error("请填写服务名和要运行的命令");
    return { name, input: { transport: "stdio", command: d.command.trim(), args: d.args.split("\n").map((a) => a.trim()).filter(Boolean), env: rows(d.env, "env") } };
  }
  const whereOf = (d) => { if (d.transport === "stdio") return d.command; try { return new URL(d.url).host; } catch { return d.url; } };
  const PASTE_ERRORS = {
    "mcp.paste.notRecognized": "这看起来不像服务链接或安装命令。检查一下是不是复制全了，或者在「编辑详情」里自己填。",
    "mcp.paste.badJson": "这段配置被截断了或者格式不对。重新完整复制一遍再粘贴。",
    "mcp.paste.incomplete": "命令里少了服务名或地址。重新完整复制一遍再粘贴。",
    "mcp.paste.badPair": "命令里有个 header 或设置没写成 Name: value 或 NAME=value。改好再粘贴。",
  };

  function secretRows(kind, rows, onChange, valuesOf) {
    const box = el("div", "m-rows");
    const update = (id, patch) => onChange(rows.map((r) => r.id === id ? { ...r, ...patch } : r), false);
    const shown = rows.filter((r) => valuesOf === "gaps" ? r.gap : true);
    for (const r of shown) {
      const wrap = el("div");
      const value = el("input", "m-input mono");
      value.type = "password"; value.autocomplete = "new-password"; value.spellcheck = false; value.value = r.value;
      value.placeholder = r.saved ? "已保存 · 留空表示不改" : "值";
      value.setAttribute("aria-label", r.name.trim() || "值");
      value.oninput = () => { r.value = value.value; update(r.id, { value: value.value }); };
      if (valuesOf) {
        const label = el("label", "m-field");
        label.append(el("span", "m-label mono", r.name), value);
        wrap.append(label);
      } else {
        const line = el("div", "m-row-line");
        const name = el("input", "m-input mono m-name");
        name.value = r.name; name.spellcheck = false; name.autocomplete = "off";
        name.placeholder = kind === "header" ? "Authorization" : "API_KEY";
        name.setAttribute("aria-label", kind === "header" ? "Header 名" : "变量名");
        name.oninput = () => { r.name = name.value; update(r.id, { name: name.value }); };
        name.onpaste = (e) => {
          const text = e.clipboardData.getData("text"); const at = text.indexOf(kind === "header" ? ":" : "=");
          if (at <= 0) return;
          e.preventDefault();
          onChange(rows.map((x) => x.id === r.id ? { ...x, name: text.slice(0, at).trim(), value: text.slice(at + 1).trim() } : x), true);
        };
        const remove = el("button", "m-icon-btn"); remove.type = "button"; remove.append(icon("x", 14));
        remove.setAttribute("aria-label", `删掉 ${r.name.trim() || "这一行"}`);
        remove.onclick = () => onChange(rows.length > 1 ? rows.filter((x) => x.id !== r.id) : [secretRow()], true);
        line.append(name, value, remove);
        wrap.append(line);
      }
      if (r.gap && !r.value.trim()) wrap.append(el("p", "m-gap", gapHint(r.gap)));
      box.append(wrap);
    }
    if (!valuesOf) {
      const more = el("button", "m-link"); more.type = "button"; more.append(icon("plus", 13), "再加一个");
      more.onclick = () => onChange([...rows, secretRow()], true);
      box.append(more);
    }
    return box;
  }

  function mcpEditor(S) {
    const ed = ui.mcpEditor;
    const adding = ed.server === null;
    const box = el("div", "m-editor");
    box.append(el("div", "m-editor-title", adding ? "添加 MCP 服务" : `编辑 ${ed.server}`));
    const draft = ed.drafts.length === 1 ? ed.drafts[0] : null;
    if (adding) {
      const label = el("label", "m-paste");
      label.append(el("span", null, "粘贴服务的链接，或者它给你的安装命令"));
      const area = el("textarea", "m-input mono"); area.rows = 3; area.spellcheck = false;
      area.placeholder = "https://mcp.example.com/mcp"; area.value = ed.text;
      area.setAttribute("aria-label", "服务链接或安装命令");
      area.oninput = () => {
        ed.text = area.value;
        ui.mcpError = null;
        const taken = (S.mcp ?? []).map((m) => m.name);
        const read = readMcpPaste(area.value, taken);
        ed.pasteError = read && !read.ok ? read.error : null;
        ed.drafts = read?.ok ? read.servers.map(draftFromPaste) : !ed.details ? [] : ed.drafts.length === 1 ? ed.drafts : [emptyDraft()];
        render();
      };
      label.append(area);
      box.append(label);
      if (ed.pasteError) box.append(el("p", "m-alert", PASTE_ERRORS[ed.pasteError] ?? "认不出来"));
      if (ed.text.trim() && ed.drafts.length && !ed.pasteError) {
        box.append(el("p", "m-found", draft ? `准备添加 ${draft.name}（${whereOf(draft)}）。` : `准备添加 ${ed.drafts.length} 个服务：${ed.drafts.map((d) => d.name).join("、")}。`));
      }
    }
    const missing = !ed.details && ed.drafts.some((d) => d.urlGap || d.headers.some((r) => r.gap) || d.env.some((r) => r.gap));
    if (missing) {
      const gaps = el("div", "m-stack");
      ed.drafts.forEach((d, index) => {
        if (ed.drafts.length > 1 && (d.urlGap || d.headers.some((r) => r.gap) || d.env.some((r) => r.gap))) gaps.append(el("div", "m-sub-title", d.name));
        if (d.urlGap) {
          const url = el("input", "m-input"); url.value = d.url; url.spellcheck = false;
          url.oninput = () => { d.url = url.value; };
          const f = el("label", "m-field"); f.append(el("span", "m-label", "服务地址"), url, el("span", "m-warn", "填上服务真正的地址：你粘贴的那个里面有占位。"));
          gaps.append(f);
        }
        const keep = (key) => (rows, rerender) => { ed.drafts[index] = { ...ed.drafts[index], [key]: rows }; if (rerender) render(); };
        gaps.append(secretRows("header", d.headers, keep("headers"), "gaps"), secretRows("env", d.env, keep("env"), "gaps"));
      });
      box.append(gaps);
    }
    if (adding && ed.drafts.length <= 1) {
      const toggle = el("button", "m-disclose"); toggle.type = "button";
      toggle.setAttribute("aria-expanded", String(ed.details));
      toggle.append(icon(ed.details ? "chevron-down" : "chevron-right", 14), "编辑详情");
      toggle.onclick = () => { ed.details = !ed.details; if (!ed.drafts.length) ed.drafts = [emptyDraft()]; render(); };
      box.append(toggle);
    }
    if ((ed.details || !adding) && draft) {
      const detail = el("div", "m-details");
      if (adding) {
        detail.append(segmented([["remote", "连接网址"], ["stdio", "运行命令"]], draft.transport, (v) => { draft.transport = v; render(); }));
      }
      const grid = el("div", "m-grid");
      const name = el("input", "m-input"); name.value = draft.name; name.maxLength = 24; name.placeholder = "github"; name.disabled = !adding;
      name.oninput = () => { draft.name = name.value.toLowerCase(); };
      grid.append(mField("服务名", name));
      const keep = (key) => (rows, rerender) => { draft[key] = rows; if (rerender) render(); };
      if (draft.transport === "remote") {
        const url = el("input", "m-input"); url.value = draft.url; url.spellcheck = false; url.placeholder = "https://mcp.example.com/mcp";
        url.oninput = () => { draft.url = url.value; };
        const urlField = mField("服务地址", url);
        if (draft.urlGap) urlField.append(el("span", "m-warn", "填上服务真正的地址：你粘贴的那个里面有占位。"));
        grid.append(urlField);
        const type = el("select", "m-input");
        for (const [v, label] of [["http", "Streamable HTTP（大多数服务）"], ["sse", "SSE（老一些的服务）"]]) { const o = el("option", null, label); o.value = v; type.append(o); }
        type.value = draft.type; type.onchange = () => { draft.type = type.value === "sse" ? "sse" : "http"; };
        grid.append(mField("连接方式", type));
        const headers = el("div", "m-span");
        headers.append(el("div", "m-label", "Headers"), secretRows("header", draft.headers, keep("headers")), el("span", "m-hint", "比如 Authorization，值写 Bearer 加你的 key。值不会显示出来；已保存的留空表示不改。"));
        grid.append(headers);
      } else {
        const cmd = el("input", "m-input"); cmd.value = draft.command; cmd.placeholder = "npx"; cmd.spellcheck = false;
        cmd.oninput = () => { draft.command = cmd.value; };
        grid.append(mField("要运行的命令", cmd));
        const args = el("textarea", "m-input mono"); args.rows = 4; args.placeholder = "-y\n@modelcontextprotocol/server-github"; args.value = draft.args; args.spellcheck = false;
        args.oninput = () => { draft.args = args.value; };
        const argsField = mField("参数 · 每行一个", args); argsField.classList.add("m-span");
        grid.append(argsField);
        const env = el("div", "m-span");
        env.append(el("div", "m-label", "环境变量"), secretRows("env", draft.env, keep("env")), el("span", "m-hint", "值可以写 ${VAR}，从 Komo 自己的环境变量里取。已保存的留空表示不改。"));
        grid.append(env);
      }
      detail.append(grid);
      box.append(detail);
    }
    if (ui.mcpError) box.append(el("p", "m-alert", ui.mcpError));
    if (adding) box.append(el("span", "m-hint", "命令会在这台电脑上运行，只添加你信任的服务。"));
    const foot = el("div", "m-foot");
    const cancel = el("button", "m-btn ghost", "取消"); cancel.type = "button";
    cancel.onclick = () => { ui.mcpEditor = null; ui.mcpError = null; render(); };
    const submit = el("button", "m-btn accent"); submit.type = "button";
    if (ui.mcpBusy === "save") submit.append(icon("loader", 13, "spin"));
    submit.append(adding ? "添加" : "保存");
    submit.disabled = !!ui.mcpBusy || !ed.drafts.length;
    submit.onclick = () => saveDrafts(adding);
    foot.append(cancel, submit);
    box.append(foot);
    return box;
  }
  function mField(label, input) { const f = el("label", "m-field"); f.append(el("span", "m-label", label), input); return f; }

  async function saveDrafts(adding) {
    const ed = ui.mcpEditor;
    let items;
    try { items = ed.drafts.map(draftInput); } catch (e) { ui.mcpError = e.message; render(); return; }
    ui.mcpBusy = "save"; ui.mcpError = null; ui.mcpNotice = null; render();
    const added = [];
    try {
      for (const item of items) {
        await call("mcpSave", item.name, item.input, adding ? null : ed.server);
        added.push(item.name);
      }
    } catch (e) { ui.mcpError = e.message; }
    ui.mcpBusy = null;
    if (added.length) {
      ui.mcpEditor = null;
      for (const name of added) delete ui.mcpProbe[name];
    }
    render();
  }

  async function testServer(m) {
    ui.mcpBusy = `test:${m.name}`; delete ui.mcpProbe[m.name]; ui.mcpError = null; render();
    try { const tools = await call("mcpTest", m.name); ui.mcpProbe[m.name] = { ok: true, tools }; }
    catch (e) { ui.mcpProbe[m.name] = { ok: false, error: e.message }; }
    ui.mcpBusy = null; render();
  }
  async function toggleServer(m) {
    ui.mcpBusy = `toggle:${m.name}`; ui.mcpError = null; render();
    try {
      await call("mcpSetEnabled", m.name, !m.enabled);
      delete ui.mcpProbe[m.name];
      ui.mcpNotice = `${m.name} 已${m.enabled ? "关闭" : "打开"}。下一轮对话就会用上这个改动。`;
    } catch (e) { ui.mcpError = e.message; }
    ui.mcpBusy = null; render();
  }
  async function removeServer(m) {
    if (!window.confirm(`删掉 MCP 服务「${m.name}」？它保存的密钥也会一起删掉。`)) return;
    ui.mcpBusy = `delete:${m.name}`; render();
    try { await call("mcpRemove", m.name); delete ui.mcpProbe[m.name]; if (ui.mcpEditor?.server === m.name) ui.mcpEditor = null; }
    catch (e) { ui.mcpError = e.message; }
    ui.mcpBusy = null; render();
  }

  const toolCount = (count) => count ? `${count} 个工具` : "没有提供工具";
  /** 只有图标的按钮，名字放在提示和 aria-label 里 */
  function iconAct(name, label, onClick, { busy = false, danger = false, pressed } = {}) {
    const b = el("button", `m-act icon${danger ? " danger" : ""}`);
    b.type = "button"; b.title = label; b.setAttribute("aria-label", label);
    if (pressed !== undefined) b.setAttribute("aria-pressed", String(pressed));
    b.disabled = !!ui.mcpBusy;
    b.append(icon(busy ? "loader" : name, 15, busy ? "spin" : ""));
    b.onclick = onClick;
    return b;
  }
  function appLogo(name, fallback) {
    const logo = el("span", "app-mark");
    const brand = appMark(name, 28);
    if (!brand) logo.classList.add("plain");
    logo.append(brand ?? icon(fallback, 19));
    return logo;
  }
  /** 一个应用或服务：图标、名字、一行小字，右边放操作 */
  function appRow(logo, name, sub, actions) {
    const row = el("div", "app-tile");
    const words = el("div", "app-words");
    const title = el("div", "app-name"); title.append(...[name].flat());
    const desc = el("div", "app-desc"); desc.append(sub); desc.title = desc.textContent;
    words.append(title, desc);
    const side = el("div", "app-actions"); side.append(...actions);
    const top = el("div", "app-top"); top.append(logo, words, side);
    row.append(top);
    return row;
  }
  /** 已经加进来的服务；预设应用和自己加的共用，自己加的多出测试和编辑 */
  function serverRow(m, preset) {
    const own = m.source === "settings";
    const needsSignIn = m.signIn === "needed";
    const probe = ui.mcpProbe[m.name];
    const live = m.status === "connected" && m.enabled;
    const busy = (kind) => ui.mcpBusy === `${kind}:${m.name}`;
    const state = needsSignIn ? "还没登录" : m.status === "connecting" ? "正在连接…" : !m.enabled ? "已关闭"
      : m.status === "failed" ? "连不上" : live ? toolCount(m.tools.length) : "";
    const where = m.transport === "remote" ? m.url : m.transport === "builtin" ? m.vault : [m.command, ...m.args].join(" ");
    const name = [el("span", null, preset?.label ?? m.name)];
    if (live) name.push(icon("check", 13, "app-ok"));
    if (!own) { const tag = el("span", "m-badge", "配置文件"); tag.title = "来自 KOMO_MCP_CONFIG，要改请改那个文件"; name.push(tag); }
    const sub = preset && m.transport !== "builtin" ? state : [state, where].filter(Boolean).join(" · ");

    const open = !!ui.mcpShowTools[m.name];
    const actions = [];
    if (live && m.tools.length) actions.push(iconAct("wrench", open ? "收起工具" : "看有哪些工具", () => { ui.mcpShowTools = { ...ui.mcpShowTools, [m.name]: !open }; render(); }, { pressed: open }));
    if (!preset && (own || m.enabled)) actions.push(iconAct("flask", "测试连接", () => testServer(m), { busy: busy("test") }));
    if (own && !preset && m.transport !== "builtin") actions.push(iconAct("pencil", "编辑", () => {
      ui.mcpEditor = { server: m.name, text: "", drafts: [draftFor(m)], details: true, pasteError: null };
      ui.mcpError = null; ui.mcpNotice = null; render(); body.querySelector(".m-editor")?.scrollIntoView({ block: "nearest" });
    }));
    if (own && m.signIn === "signed_in") actions.push(iconAct("logout", "退出登录", () => { ui.mcpConfirmOut = m.name; render(); }, { busy: busy("auth") }));
    if (own) actions.push(iconAct("trash", "移除", () => removeServer(m), { danger: true, busy: busy("delete") }));
    if (own && needsSignIn) {
      const login = el("button", "app-btn"); login.type = "button"; login.disabled = !!ui.mcpBusy;
      login.append(busy("auth") ? icon("loader", 14, "spin") : "登录");
      login.onclick = () => signIn(m);
      actions.push(login);
    } else if (own) {
      const toggle = switchEl(m.enabled, () => toggleServer(m), `${m.enabled ? "关闭" : "打开"} ${preset?.label ?? m.name}`);
      toggle.disabled = !!ui.mcpBusy;
      actions.push(toggle);
    }
    const row = appRow(appLogo(m.name, m.transport === "remote" ? "globe" : m.transport === "builtin" ? "file" : "server-cog"), name, sub, actions);

    if (ui.mcpConfirmOut === m.name) {
      const line = el("div", "m-confirm");
      const cancel = el("button", "app-btn", "取消"); cancel.type = "button"; cancel.onclick = () => { ui.mcpConfirmOut = null; render(); };
      const out = el("button", "app-btn danger", "退出登录"); out.type = "button"; out.onclick = () => { ui.mcpConfirmOut = null; signIn(m); };
      line.append(el("span", null, `退出后 Komo 就不能用 ${preset?.label ?? m.name} 的工具了，要用时得重新登录。`), cancel, out);
      row.append(line);
    }
    // 出错才多一行；刚测过的结果优先
    const error = probe ? (probe.ok ? null : probe.error) : m.status === "failed" && !needsSignIn ? m.error || "连不上" : null;
    if (error) {
      const line = el("div", "m-result danger");
      line.append(el("span", "m-result-line", error), retry(m));
      row.append(line);
    } else if (probe?.ok) {
      const line = el("div", "m-result ok");
      line.append(icon("check-circle", 14), `连得上，${toolCount(probe.tools.length)}`);
      row.append(line);
    }
    if (open && live) {
      const tools = el("div", "m-tools");
      for (const t of m.tools) tools.append(el("span", "m-tool", t));
      row.append(tools);
    }
    return row;
  }
  async function signIn(m) {
    ui.mcpBusy = `auth:${m.name}`; ui.mcpError = null; ui.mcpNotice = m.signIn === "needed" ? "已在浏览器打开登录页，授权后回到这里。" : null; render();
    try {
      await call(m.signIn === "needed" ? "mcpSignIn" : "mcpSignOut", m.name);
      ui.mcpNotice = m.signIn === "needed" ? `${m.name} 已登录。` : `${m.name} 已退出登录。`;
    } catch (e) { ui.mcpError = e.message; ui.mcpNotice = null; }
    ui.mcpBusy = null; render();
  }
  // 应用页照 OpenMausBot 的 PluginsPanel + AppTile：品牌图标、名字、一行小字，操作都是图标
  const PRESETS = [
    { id: "notion", label: "Notion", desc: "页面和数据库", auth: "在浏览器里登录" },
    { id: "github", label: "GitHub", desc: "仓库、Issue 和 PR", auth: "用 GitHub 账号登录" },
    { id: "gmail", label: "Gmail", desc: "邮件和草稿", auth: "用 Google 登录" },
    { id: "google-calendar", label: "Google 日历", desc: "日程和空闲时间", auth: "用 Google 登录" },
    { id: "google-drive", label: "Google Drive", desc: "云端硬盘文件", auth: "用 Google 登录" },
    { id: "obsidian", label: "Obsidian", desc: "本机笔记", auth: "选一个 vault 文件夹" },
  ];
  const OAUTH_PRESETS = new Set(["notion", "gmail", "google-calendar", "google-drive"]);
  function presetTile(p, S) {
    const locked = p.id.startsWith("g") && p.id !== "github" && !S.googleReady;
    const connect = iconAct(locked ? "key" : "plus", locked ? `连接 ${p.label}：先填你的 Google OAuth 客户端` : `连接 ${p.label}：${p.auth}`,
      () => { if (locked) { ui.googleForm = ui.googleForm === p.id ? null : p.id; render(); } else connectPreset(p); }, { busy: ui.mcpBusy === `preset:${p.id}` });
    connect.classList.add("add");
    const row = appRow(appLogo(p.id, "puzzle"), el("span", null, p.label), p.desc, [connect]);
    if (ui.googleForm === p.id) row.append(googleForm(p));
    if (p.id === "github" && ui.githubCode) row.append(githubCodeLine());
    return row;
  }
  // Google 自己的 MCP 只认你在 Google Cloud 建的 OAuth 客户端（OpenMausBot 也一样），这里就地填，不用改 .env
  function googleForm(p) {
    const form = el("form", "m-oauth-form");
    const id = el("input", "m-input"); id.placeholder = "Client ID（…apps.googleusercontent.com）"; id.required = true;
    const secret = el("input", "m-input"); secret.placeholder = "Client Secret"; secret.type = "password";
    const help = el("a", "m-link", "怎么建一个 OAuth 客户端 ›"); help.href = "https://developers.google.com/workspace/guides/create-credentials#oauth-client-id"; help.target = "_blank"; help.rel = "noopener";
    const go = el("button", "app-btn primary", "登录 Google"); go.type = "submit";
    form.append(el("p", null, "Google 只让你自己的 OAuth 客户端连 Gmail、日历和 Drive。建一个「桌面应用」类型的客户端，把这两项贴进来，下次 Gmail、日历、Drive 都能用它。"), id, secret, el("div", "m-oauth-actions"));
    form.lastChild.append(help, go);
    form.onsubmit = (e) => { e.preventDefault(); ui.googleForm = null; connectPreset(p, { clientId: id.value.trim(), clientSecret: secret.value.trim() }); };
    return form;
  }
  function githubCodeLine() {
    const line = el("div", "m-device");
    const code = el("button", "m-device-code", ui.githubCode.code); code.type = "button"; code.title = "复制";
    code.onclick = () => { navigator.clipboard.writeText(ui.githubCode.code).then(() => toast("已复制登录码")).catch(() => {}); };
    const open = el("a", "app-btn primary", "打开 GitHub"); open.href = ui.githubCode.url; open.target = "_blank"; open.rel = "noopener";
    const cancel = el("button", "app-btn", "取消"); cancel.type = "button";
    cancel.onclick = () => { call("githubLoginCancel").catch(() => {}); ui.githubCode = null; ui.mcpBusy = null; ui.mcpNotice = null; render(); };
    line.append(el("span", null, "在 GitHub 打开的页面里输入这个码："), code, open, cancel);
    return line;
  }
  async function connectPreset(p, options = {}) {
    ui.mcpBusy = `preset:${p.id}`; ui.mcpError = null; ui.mcpNotice = OAUTH_PRESETS.has(p.id) ? "已在浏览器打开登录页，授权后回到这里。" : null; render();
    try {
      if (p.id === "obsidian") { if (await call("chooseVault")) ui.mcpNotice = "Obsidian 已连接。"; }
      else if (p.id === "github") {
        const started = await call("githubLoginStart");
        if (!started.connected) {
          ui.githubCode = started; render();
          await call("githubLoginWait");
        }
        ui.mcpNotice = "GitHub 已连接。";
      } else { await call("mcpPreset", p.id, options); ui.mcpNotice = `${p.label} 已连接。`; }
    } catch (e) { ui.mcpError = e.message; ui.mcpNotice = null; }
    ui.githubCode = null; ui.mcpBusy = null; render();
  }
  function appSection(title, rows, cls = "") {
    const section = el("section", "app-section");
    const list = el("div", `app-grid ${cls}`.trim()); list.append(...rows);
    section.append(el("h3", "app-section-title", title), list);
    return section;
  }
  function retry(m) {
    const b = el("button", "m-retry", "再试一次"); b.type = "button"; b.disabled = !!ui.mcpBusy;
    b.onclick = async () => {
      delete ui.mcpProbe[m.name];
      try {
        if (m.enabled) await call("mcpReconnect", m.name);
        else await call("mcpSetEnabled", m.name, true);
      } catch (e) { ui.mcpError = e.message; }
      render();
    };
    return b;
  }

  function mcpPage(S) {
    const servers = S.mcp ?? [];
    const presetOf = (m) => m.source === "settings" ? PRESETS.find((p) => p.id === m.name) : undefined;
    const added = servers.filter(presetOf);
    const rest = PRESETS.filter((p) => !added.some((m) => m.name === p.id));
    const own = servers.filter((m) => !presetOf(m));

    const head = el("header", "s-page-head m-head");
    const words = el("div");
    words.append(el("h2", null, "应用与 MCP"), el("p", null, "连接后，Komo 就能用它们的工具。"));
    const refresh = el("button", "m-icon-btn"); refresh.type = "button"; refresh.title = "全部重连"; refresh.setAttribute("aria-label", "全部重连");
    refresh.append(icon("refresh", 16));
    refresh.disabled = !!ui.mcpBusy;
    refresh.onclick = async () => { ui.mcpProbe = {}; for (const m of servers) if (m.enabled) await call("mcpReconnect", m.name).catch(() => {}); render(); };
    const tools = el("div", "m-head-actions"); tools.append(refresh);
    head.append(words, tools);

    const column = el("div", "m-body");
    if (ui.mcpError && !ui.mcpEditor) column.append(el("div", "m-banner danger", ui.mcpError));
    if (ui.mcpNotice) column.append(el("div", "m-banner ok", ui.mcpNotice));
    if (added.length) column.append(appSection("已添加", added.map((m) => serverRow(m, presetOf(m))), "wide"));
    if (rest.length) column.append(appSection("更多应用", rest.map((p) => presetTile(p, S))));

    const rows = own.map((m) => serverRow(m));
    if (ui.mcpEditor) rows.push(mcpEditor(S));
    else {
      const add = iconAct("plus", "添加 MCP 服务", () => {
        ui.mcpEditor = { server: null, text: "", drafts: [], details: false, pasteError: null };
        ui.mcpError = null; ui.mcpNotice = null; render();
        body.querySelector(".m-editor")?.scrollIntoView({ block: "nearest" }); body.querySelector(".m-paste textarea")?.focus();
      });
      add.classList.add("add");
      rows.push(appRow(appLogo("", "server-cog"), el("span", null, "添加 MCP 服务"), "粘贴链接或安装命令", [add]));
    }
    column.append(appSection("自定义", rows, "wide"));
    return [head, column];
  }

  // ── 外观、通知、关于 ─────────────────────────────────────────
  function segmented(options, value, onPick) {
    const g = el("div", "s-seg");
    g.setAttribute("role", "radiogroup");
    for (const [id, label] of options) {
      const b = el("button", id === value ? "on" : "", label);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(id === value));
      b.onclick = () => onPick(id);
      g.append(b);
    }
    return g;
  }
  function appearancePage() {
    const g = group("主题");
    g.append(card(row({ title: "外观", sub: "跟随系统时，系统切到深色 Komo 也跟着变。", control: segmented([["system", "跟随系统"], ["midnight", "深色"], ["daylight", "浅色"]], appearance.get(), (v) => { appearance.set(v); render(); }) })));
    return [pageHead("外观"), g];
  }
  function notificationsPage() {
    const g = group("系统通知");
    g.append(card(row({ title: "定时任务到点时通知我", sub: "Komo 窗口不在前台时，用系统通知提醒。", control: switchEl(notifications.get(), async (on) => { await notifications.set(on); render(); }, "定时任务通知") })));
    return [pageHead("通知"), g];
  }
  function aboutPage(S) {
    const mod = platform === "darwin" ? "⌘" : "Ctrl+";
    const keys = group("快捷键");
    keys.append(card(...[[`${mod}T`, "新会话"], [`${mod}K`, "搜索会话"], [`${mod}\\`, "收起或展开侧栏"], [`${mod},`, "打开设置"], ["Enter", "发送；Shift+Enter 换行"], ["Esc", "关掉菜单和面板"]]
      .map(([k, label]) => row({ title: label, control: el("kbd", "s-kbd", k) }))));
    const about = group("关于");
    const rows = [row({ title: "工作区", sub: el("span", "s-path inline", S.root) })];
    if (S.traceBase) {
      const a = el("a", "s-btn secondary", "打开 Langfuse");
      a.href = S.traceBase.replace(/traces\/$/, "sessions"); a.target = "_blank"; a.rel = "noopener";
      rows.push(row({ title: "追踪", sub: "每一轮都记在 Langfuse 里。", control: a }));
    }
    rows.push(row({ title: "界面", sub: "设计参考 OpenMausBot（Apache-2.0）。" }));
    about.append(card(...rows));
    return [pageHead("快捷键与关于"), keys, about];
  }

  // ── 画 ──────────────────────────────────────────────────────
  let draft, filter = "";
  const expandedMemories = new Set();
  function personalPage(S) {
    draft ??= {...S.profile};
    const profile = group("关于你","仅保存在本机，随对话提供给当前模型。留空即可清除。");
    const form = el("div","s-card profile-form");
    for (const [key,label,hint,max] of [["name","怎么称呼你","昵称",60],["about","关于你","例如，主要练指弹，正在学习即兴伴奏",600],["style","希望 Komo 怎么回答","例如，先示范，再解释每一步",400]]) {
      const input = key === "name" ? textInput(draft[key],hint) : el("textarea","s-input");
      input.value = draft[key] || ""; input.placeholder = hint; input.maxLength = max;
      input.oninput = () => { draft[key] = input.value; };
      form.append(field(label,input));
    }
    form.append(button("保存资料","primary",async () => {
      try { await call("saveProfile",draft.name||"",draft.about||"",draft.style||""); toast("已保存，下轮对话生效"); }
      catch(e) { toast(e.message); }
    }));
    profile.append(form);
    const controls = group("长期记忆","自动整理你主动分享的偏好、经历和目标。仅将筛选后的用户陈述写入记忆库。切换对话引擎不改变记忆模型。使用云模型时，相关问答会发给服务商。关闭后保留已有记忆。");
    const toggle = switchEl(!!S.hindsight,async enabled=>{
      try { await call("enableHindsight",enabled); } catch(e){toast(e.message);}
    },"使用长期记忆");
    controls.append(card(row({title:"在对话中使用记忆",sub:S.hindsight || "已关闭",control:S.managedMemory ? toggle : null})));
    if (S.managedMemory) {
      const source = el("select", "m-input");
      source.setAttribute("aria-label","记忆推理来源");
      for (const [value,label] of [["codex","Codex 登录账号"],["api","默认 API"]]) {
        const option = el("option",null,label);
        option.value = value;
        source.append(option);
      }
      source.value = S.memoryProvider;
      source.onchange = async () => {
        source.disabled = true;
        try { await call("setMemoryProvider",source.value); }
        catch(e) { source.value = S.memoryProvider; toast(e.message); }
        finally { source.disabled = false; }
      };
      controls.append(card(row({title:"记忆推理来源",sub:"Hindsight 在本机存储。所选服务处理查询改写、事实抽取和回顾，使用相应额度。",control:source})));
    }
    const list = el("div","s-card personal-list");
    const search = textInput(filter,"搜索已保存的记忆","search");
    const paint = () => {
      const query = filter.trim().toLowerCase();
      const matches = f => f.text.toLowerCase().includes(query);
      const items = S.memory.filter(f => matches(f) || f.evidence?.some(matches));
      list.replaceChildren(...items.map(f => {
        const forget = button("忘掉","quiet",async () => {
          forget.disabled = true;
          try { await call("forgetMemory",f.id); toast("已忘掉，不会再用于对话"); }
          catch(e) { forget.disabled = false; toast(e.message); }
        });
        const sources = f.sources?.length ? f.evidence ?? [] : f.sessionId ? [f] : [];
        let details;
        if (sources.length || f.sources?.length) {
          details = el("details","memory-sources");
          details.open = expandedMemories.has(f.id) || !matches(f);
          details.ontoggle = () => {
            if (details.isConnected && matches(f)) {
              if (details.open) expandedMemories.add(f.id);
              else expandedMemories.delete(f.id);
            }
          };
          details.append(el("summary",null,f.sources?.length ? "查看来源 · " + f.sources.length : "来源对话"));
          for (const source of sources) {
            const session = S.sessions.find(s => s.id === source.sessionId);
            if (source !== f) details.append(el("p",null,source.text));
            if (session) details.append(button(session.title || session.id,"quiet",() => { close(); ctx.openSource(session.id); }));
            else if (source.sessionId) details.append(el("p",null,"原对话不可用"));
          }
          if (sources.length < f.sources.length) details.append(el("p",null,"部分来源不在最近的记录中。"));
        }
        return row({title:f.text,sub:[f.topic,f.date].filter(Boolean).join(" · "),control:forget,message:details});
      }));
      if (!items.length) list.append(row({title:filter ? "没有匹配的记忆" : "暂无记忆", sub:filter ? "" : "试着说「我喜欢指弹吉他」，等整理完成后再来看看。"}));
    };
    search.oninput = () => { filter = search.value; paint(); };
    paint();
    const refresh = button("刷新","secondary",async()=>{
      try { await call("refreshHindsight");toast("记忆已刷新"); } catch(e){toast(e.message);}
    });
    const saved = group("已保存的记忆","显示最近 100 条有效记录，归纳下可查看来源。忘掉归纳会一并停用其来源事实。",refresh);
    saved.append(search,list);
    return [pageHead("个人资料与记忆"),profile,controls,...(S.hindsight?[saved]:[])];
  }

  function render() {
    if (frame.hidden) return;
    const S = snapshot();
    if (!S) return;
    renderNav();
    const keep = body.scrollTop;
    // 只把光标放回正在打字的框；点按钮引起的重画不抢焦点
    const focused = document.activeElement?.matches?.("input, textarea, select") && body.contains(document.activeElement) ? document.activeElement : null;
    const focusPath = focused ? indexPath(focused) : null;
    const column = el("div", "s-column");
    const parts = page === "personal" ? personalPage(S) : page === "ai" ? aiPage(S) : page === "mcp" ? mcpPage(S) : page === "brief" ? briefPage(S.brief, { el, row, card, group, switchEl, button, textInput, pageHead, call, toast, stamp: ctx.stamp, setUp: () => { close(); ctx.draft("每天早上给我一份简报。先看我的 "); } }) : page === "skills" ? skillsPage(S.skills, { el, row, card, group, switchEl, button, pageHead, call, toast, teach: () => { close(); ctx.draft("学一下这件事怎么做，以后都照这样来："); } }) : page === "appearance" ? appearancePage() : page === "notifications" ? notificationsPage() : aboutPage(S);
    column.append(...parts);
    body.replaceChildren(column);
    ctx.hydrate?.(body);
    body.scrollTop = keep;
    if (focusPath) restoreFocus(focusPath, focused);
  }
  // 重画时把光标放回原来那个输入框
  function indexPath(node) {
    const all = [...body.querySelectorAll("input, textarea, select")];
    return { index: all.indexOf(node), start: node.selectionStart, end: node.selectionEnd };
  }
  function restoreFocus(path) {
    const all = [...body.querySelectorAll("input, textarea, select")];
    const node = all[path.index];
    if (!node) return;
    node.focus({ preventScroll: true });
    if (path.start != null && "setSelectionRange" in node) try { node.setSelectionRange(path.start, path.end); } catch {}
  }

  function open(section = page) {
    page = PAGES.some((p) => p.id === section) ? section : "ai";
    opener = document.activeElement;
    frame.hidden = false;
    document.documentElement.classList.add("settings-open");
    search.value = "";
    render();
    frame.querySelector(".s-nav-item.on")?.focus();
  }
  function close() {
    if (frame.hidden) return;
    draft = undefined; filter = "";
    frame.hidden = true;
    document.documentElement.classList.remove("settings-open");
    if (opener?.isConnected) opener.focus();
  }

  frame.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) close(); });
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    const first = PAGES.find((p) => !q || p.label.toLowerCase().includes(q) || p.keywords.includes(q));
    if (first && first.id !== page) { page = first.id; render(); } else renderNav();
  });
  frame.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (search.value) { search.value = ""; renderNav(); } else close(); }
    else if (e.key === "/" && !e.target.closest("input, textarea")) { e.preventDefault(); search.focus(); }
    else if (e.key === "Tab") {
      // 焦点留在设置里
      const focusables = [...frame.querySelectorAll("button, input, textarea, a[href], summary")].filter((n) => !n.disabled && n.getClientRects().length);
      const first = focusables[0], last = focusables.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  return {
    open, close, render,
    get isOpen() { return !frame.hidden; },
    attention: () => PAGES.some((p) => attention(p.id)),
  };
}
