// 设置里的 AI 页：照 OpenMausBot 的 EnginesSettings、ClaudeSignIn、ClaudeEndpoints（Apache-2.0）。
//   Claude / ChatGPT   这台电脑上的登录、另加的账号、另加的接口，各是一行
//   API 服务           Komo 自己的循环直接接的服务
// 密码和登录凭据只在官方程序手里；key 存进设置文件后，界面只知道「有没有」。
import { appMark } from "./app-marks.js";

const DRIVERS = [
  { id: "claude", title: "Claude", hint: "用 Claude 订阅，由这台电脑上的 Claude Code 运行。", signIn: "登录 Claude", page: "Claude" },
  { id: "codex", title: "ChatGPT", hint: "用 ChatGPT 订阅，由这台电脑上的 Codex 运行。", signIn: "连接 ChatGPT", page: "OpenAI" },
];
// 兼容 Claude Code 的接口地址，来自 OpenMausBot 的 model-catalog/presets.ts
const CLAUDE_HOSTS = [
  ["DeepSeek", "https://api.deepseek.com/anthropic"], ["Kimi", "https://api.moonshot.ai/anthropic"], ["GLM", "https://api.z.ai/api/anthropic"],
  ["MiniMax", "https://api.minimax.io/anthropic"], ["OpenRouter", "https://openrouter.ai/api"],
];
const TIERS = [["opus", "Opus 用"], ["sonnet", "Sonnet 用"], ["haiku", "Haiku 用"], ["smallFast", "小任务用"]];
const PLAN = { max: "Max", pro: "Pro", plus: "Plus", team: "Team", enterprise: "企业版", business: "Business", free: "免费版", edu: "Edu", go: "Go" };
const insecure = (url) => /^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.|\[::1\])/i.test(url);

export function engineLogo(engine, size = 18) {
  return appMark(engine.endpoint?.preset ?? (engine.driver === "pi" ? "" : engine.driver), size);
}

export function createAiPage(kit) {
  const { el, icon, button, group, card, row, status, field, textInput, banner, copy, call, toast, render } = kit;
  const ui = { open: null, adding: null, form: null, confirm: null, busy: null, note: {}, code: {}, rename: null, presets: null, scanning: false };

  /** 跑一个操作：按钮变忙，出错写在那一行下面 */
  async function act(id, name, work, done) {
    if (ui.busy) return;
    ui.busy = `${id}:${name}`; delete ui.note[id]; render();
    try { const value = await work(); if (done) toast(done); ui.busy = null; render(); return value; }
    catch (e) { ui.note[id] = e.message; ui.busy = null; render(); }
  }
  const busy = (id, name) => ui.busy === `${id}:${name}`;
  const actButton = (id, name, text, kind, work, done) => {
    const b = button(busy(id, name) ? "请稍等…" : text, kind, () => act(id, name, work, done));
    b.disabled = !!ui.busy;
    return b;
  };
  function logo(engine) {
    const m = el("span", "app-mark ai");
    const brand = engineLogo(engine, 20);
    if (brand) m.append(brand);
    else if (engine.driver === "pi") { m.classList.add("plain"); m.append(icon(engine.id === "pi" ? "sparkle" : "server", 17)); }
    return m;
  }

  function statusOf(e) {
    if (e.signIn && e.signIn.phase !== "failed") return status("none", { starting: "正在准备登录…", waiting: "等你在浏览器里登录", checking: "正在确认登录…" }[e.signIn.phase]);
    const host = (() => { try { return new URL(e.endpoint?.baseUrl).host; } catch { return null; } })();
    if (e.driver === "pi") {
      return e.state === "ready" ? status("ok", [e.detail, host].filter(Boolean).join(" · ")) : status("warning", e.error ? `设置有误：${e.error}` : "还没设置");
    }
    const version = e.detail ? `v${e.detail}` : null;
    switch (e.state) {
      case "ready": {
        if (e.kind === "endpoint") return status("ok", [host, e.endpoint.model ?? `${e.endpoint.models?.length ?? 0} 个模型`].join(" · "));
        const plan = e.plan ? PLAN[e.plan] ?? e.plan : null;
        return status(e.login === "signed-in" ? "ok" : "none", [e.email ?? (e.login === "signed-in" ? "已登录" : "登录状态未知"), e.method === "api-key" ? "按 API key 计费" : plan, version].filter(Boolean).join(" · "));
      }
      case "signed-out": return status("warning", ["还没登录", version].filter(Boolean).join(" · "));
      case "missing": return status("none", "没装");
      case "failed": return status("danger", "程序启动失败");
      default: return status("none", "检测中…");
    }
  }

  function commandLine(command) {
    const line = el("div", "s-command");
    const b = button("复制", "ghost");
    b.onclick = () => copy(command, b);
    line.append(el("code", null, command), b);
    return line;
  }
  function details(title, ...children) {
    const d = el("details", "s-details");
    const key = title;
    d.open = !!ui.details?.[key];
    d.ontoggle = () => { (ui.details ??= {})[key] = d.open; };
    d.append(el("summary", null, title), ...children);
    return d;
  }

  // ── 登录 ────────────────────────────────────────────────────
  const start = (e, device) => act(e.id, "signIn", () => call("aiSignIn", e.id, device));
  function signInPane(e) {
    const d = DRIVERS.find((x) => x.id === e.driver), s = e.signIn;
    const pane = el("div", "s-row-pane ai-flow");
    const cancel = button("取消", "ghost", () => act(e.id, "cancel", () => call("aiSignInCancel", e.id)));
    if (s.phase === "failed") {
      const line = el("div", "s-form-actions start");
      line.append(button("重新登录", "primary", () => start(e)), cancel);
      pane.append(banner("danger", s.message), line);
      return pane;
    }
    if (s.phase !== "waiting") {
      const line = el("div", "ai-wait"); line.append(icon("loader", 15, "spin"), s.phase === "starting" ? `正在向 ${d.page} 要登录链接…` : "正在确认…", cancel);
      pane.append(line);
      return pane;
    }
    const open = el("a", "s-btn secondary", "重新打开登录页"); open.href = s.url; open.target = "_blank"; open.rel = "noopener";
    const line = el("div", "ai-wait"); line.append(icon("loader", 15, "spin"), el("span", null, `在打开的 ${d.page} 页面上登录，完成后这里会自动更新。`));
    const tools = el("div", "s-form-actions start"); tools.append(open, cancel);
    pane.append(line);
    if (s.userCode) {
      const code = el("div", "ai-code"); const b = button("复制", "ghost"); b.onclick = () => copy(s.userCode, b);
      code.append(el("b", null, s.userCode), b);
      pane.append(el("p", null, "在页面上输入这个码。只输入你自己刚要来的码。"), code);
    }
    pane.append(tools);
    if (s.acceptsCode) {
      const input = textInput(ui.code[e.id] ?? "", "粘贴页面上的授权码", "password");
      input.setAttribute("aria-label", "授权码");
      input.oninput = () => { ui.code[e.id] = input.value; };
      const send = button("提交", "secondary", () => act(e.id, "code", async () => { const code = ui.code[e.id]; await call("aiSignInCode", e.id, code); delete ui.code[e.id]; }));
      const box = el("div", "ai-inline"); box.append(input, send);
      pane.append(details("页面给了一串授权码？", box));
    }
    return pane;
  }

  // ── 一行 ────────────────────────────────────────────────────
  function confirmPane(e) {
    const out = ui.confirm.what === "signOut";
    const text = out
      ? e.kind === "default" ? `会退出这台电脑上的 ${e.driver === "claude" ? "Claude Code" : "Codex"}，终端里也要重新登录。会话记录还在。` : `只退出「${e.label}」，别的账号不受影响。`
      : e.kind === "account" ? `从 Komo 里移除「${e.label}」。不会退出登录，目录也留着；用过它的会话要另选 AI。` : `移除「${e.label}」和它的 key。用过它的会话要另选 AI。`;
    const box = el("div", "ai-confirm");
    const line = el("div", "s-form-actions start");
    line.append(actButton(e.id, "confirm", out ? "退出登录" : "移除", "danger", async () => { await call(out ? "aiSignOut" : "aiRemove", e.id); ui.confirm = null; ui.open = null; }, out ? "已退出登录" : "已移除"),
      button("算了", "ghost", () => { ui.confirm = null; render(); }));
    box.append(el("p", null, text), line);
    return box;
  }

  function pane(S, e) {
    const box = el("div", "s-row-pane");
    if (e.state === "missing") box.append(el("p", null, "在终端里装好，再点「重新检测」："), commandLine(e.install));
    if (e.state === "failed") box.append(el("p", null, "找到了程序，但它跑不起来。更新一下，或者换一个程序："), commandLine(e.update));
    if (ui.rename?.id === e.id) {
      const input = textInput(ui.rename.value, "名称"); input.oninput = () => { ui.rename.value = input.value; };
      const line = el("div", "ai-inline");
      line.append(input, actButton(e.id, "rename", "保存", "primary", async () => { await call("aiRename", e.id, ui.rename.value); ui.rename = null; }), button("取消", "ghost", () => { ui.rename = null; render(); }));
      box.append(line);
    }
    const tools = el("div", "ai-tools");
    const tool = (name, text, run, danger) => { const b = el("button", `m-act${danger ? " danger" : ""}`); b.type = "button"; b.disabled = !!ui.busy; b.append(icon(name, 14), text); b.onclick = run; tools.append(b); };
    if (e.available && S.engine !== e.id && !S.session.messages) tool("check", "当前会话用它", () => act(e.id, "use", () => call("setEngine", e.id, S.session.id), `当前会话改用 ${e.label}`));
    if (e.endpoint) {
      if (e.source !== "env") tool("refresh", busy(e.id, "models") ? "刷新中…" : "刷新模型", () => act(e.id, "models", async () => { const n = await call("aiRefreshModels", e.id); toast(`找到 ${n} 个模型`); }));
      tool("pencil", "编辑", () => openForm(e.driver, e));
    } else if (e.driver === "pi") tool("pencil", "设置", () => openForm("pi", e));
    if (e.kind === "account") tool("pencil", "改名", () => { ui.rename = { id: e.id, value: e.label }; render(); });
    tool("minusc", "在菜单里隐藏", () => act(e.id, "hide", async () => { await call("aiHide", e.id, true); ui.open = null; }));
    if (e.login === "signed-in" && e.kind !== "endpoint") tool("logout", "退出登录", () => { ui.confirm = { id: e.id, what: "signOut" }; render(); });
    if (e.kind !== "default" || (e.driver === "pi" && e.source === "settings")) tool("trash", "移除", () => { ui.confirm = { id: e.id, what: "remove" }; render(); }, true);
    box.append(tools);
    if (e.id === "pi") {
      box.append(el("p", "s-note", "记忆推理可在「个人资料与记忆」中选择此接口或 Codex 账号。当前来源：" +
        (e.source === "env" ? ".env" : e.source === "settings" ? "手动设置" : "未配置") +
        "。环境变量：LLM_BASE_URL、LLM_API_KEY、LLM_MODEL（KOMO_MODEL 优先）。修改 .env 后重启。"));
      if (e.envReady && e.source === "settings") box.append(button("恢复使用 .env", "secondary", () => {
        if (confirm("移除手动保存的默认接口，切回 .env？")) act(e.id,"env",() => call("aiRemove",e.id));
      }));
    }
    if (e.state === "signed-out") {
      if (e.driver === "codex") box.append(button("换成设备码登录", "ghost", () => start(e, true)));
      box.append(details("在终端里登录", commandLine(e.loginCommand), el("p", "s-note", "登录完回来点「重新检测」。")));
    }
    if (e.driver !== "pi" && e.kind === "default") {
      const path = el("div", "s-form-actions start");
      path.append(button("换一个程序…", "secondary", () => act(e.id, "path", () => call("chooseCodingAgent", e.driver, false))));
      if (e.manual) path.append(button("恢复自动查找", "ghost", () => act(e.id, "path", () => call("chooseCodingAgent", e.driver, true))));
      box.append(details("程序路径与更新", el("div", "s-path", e.path ?? "没找到"), path, ...(e.state === "ready" ? [commandLine(e.update)] : [])));
    }
    return box;
  }

  function engineRow(S, e) {
    const wrap = el("div", "s-row-group");
    const open = ui.open === e.id;
    const controls = [];
    if (S.engine === e.id) controls.push(el("span", "s-chip", "当前会话"));
    if (e.state === "signed-out" && !e.signIn) controls.push(actButton(e.id, "signIn", DRIVERS.find((d) => d.id === e.driver).signIn, "primary", () => call("aiSignIn", e.id)));
    if (e.state === "setup") controls.push(button("设置", "primary", () => openForm("pi", e)));
    if (e.state === "missing" && !open) controls.push(button("安装", "secondary", () => { ui.open = e.id; render(); }));
    const more = el("button", "m-act icon"); more.type = "button"; more.title = open ? "收起" : "管理"; more.setAttribute("aria-label", `${more.title} ${e.label}`); more.setAttribute("aria-expanded", String(open));
    more.append(icon(open ? "chevron-down" : "more", 16));
    more.onclick = () => { ui.open = open ? null : e.id; ui.confirm = null; ui.rename = null; render(); };
    controls.push(more);
    wrap.append(row({ lead: logo(e), title: e.label, sub: statusOf(e), control: controls, cls: "tall" }));
    if (e.signIn) wrap.append(signInPane(e));
    if (ui.note[e.id]) { const n = el("div", "s-row-pane"); n.append(banner("danger", ui.note[e.id])); wrap.append(n); }
    if (ui.confirm?.id === e.id) { const c = el("div", "s-row-pane"); c.append(confirmPane(e)); wrap.append(c); }
    else if (open && !(e.signIn && e.signIn.phase !== "failed")) wrap.append(pane(S, e));
    if (ui.form?.id === e.id) wrap.append(formPane());
    return wrap;
  }

  // ── 接口表单 ─────────────────────────────────────────────────
  async function openForm(driver, e) {
    const p = e?.endpoint ?? {};
    ui.form = {
      driver, id: e?.id ?? null, hasKey: !!p.hasKey, name: e && e.kind !== "default" ? e.label : "", preset: p.preset ?? (driver === "pi" && !e?.endpoint ? "openai" : ""), baseUrl: p.baseUrl ?? "", apiKey: "",
      model: p.model ?? "", models: p.models ?? null, ...Object.fromEntries(TIERS.map(([k]) => [k, p[k] ?? ""])), test: null,
    };
    ui.adding = null;
    if (e) ui.open = null;
    render();
    if (driver === "pi" && !ui.presets) { try { ui.presets = await call("aiPresets"); } catch { ui.presets = []; } render(); }
  }
  const payload = (f) => ({ ...f, test: undefined, hasKey: undefined, models: f.models ?? undefined, name: f.name.trim() || ui.presets?.find((p) => p.id === f.preset)?.label || "" });

  function formPane() {
    const f = ui.form, key = `form:${f.id ?? f.driver}`, pi = f.driver === "pi";
    const preset = pi ? ui.presets?.find((p) => p.id === f.preset) : null;
    const box = el("div", "s-editor");
    box.append(el("h4", null, f.id ? "编辑接口" : pi ? "添加 API 服务" : f.driver === "claude" ? "让 Claude Code 用别的接口" : "让 Codex 用别的接口"));
    if (f.id === "pi") {
      const paste = textInput("", "粘贴 .env 中的三项 LLM 配置", "password");
      paste.onpaste = event => {
        event.preventDefault();
        const values = {};
        for (const line of event.clipboardData.getData("text/plain").split(/\r?\n/)) {
          const match = line.match(/^\s*(?:export\s+)?(LLM_BASE_URL|LLM_API_KEY|LLM_MODEL|KOMO_MODEL)\s*=\s*(.*?)\s*$/);
          if (match) values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
        }
        const model = values.KOMO_MODEL || values.LLM_MODEL;
        if (!values.LLM_API_KEY || !values.LLM_BASE_URL || !model) return toast("需要 LLM_BASE_URL、LLM_API_KEY 和 LLM_MODEL");
        Object.assign(f,{preset:"",baseUrl:values.LLM_BASE_URL,apiKey:values.LLM_API_KEY,model,models:null,test:null});
        render();
      };
      box.append(field("从 .env 粘贴 · 默认 Komo 接口",paste),
        el("p","s-note","只导入接口、模型和密钥。检查地址后再保存，不修改原文件。"));
    }
    const bind = (name, placeholder, type) => { const i = textInput(f[name], placeholder, type); i.oninput = () => { f[name] = i.value; f.test = null; }; return i; };
    if (pi) {
      const select = el("select", "s-input");
      for (const p of [...ui.presets ?? [], { id: "", label: "自定义（OpenAI 兼容地址）" }]) { const o = el("option", null, p.label); o.value = p.id; select.append(o); }
      select.value = f.preset;
      select.onchange = () => { Object.assign(f, { preset: select.value, model: "", models: null, test: null, baseUrl: "", hasKey: false }); render(); };
      box.append(field("服务", select));
    } else if (f.driver === "claude") {
      const chips = el("div", "ai-tools");
      for (const [name, url] of CLAUDE_HOSTS) { const b = el("button", "m-act", name); b.type = "button"; b.setAttribute("aria-pressed", String(f.baseUrl === url)); b.onclick = () => { Object.assign(f, { baseUrl: url, name: f.name || name, models: null, test: null }); render(); }; chips.append(b); }
      box.append(chips);
    }
    if (f.id !== "pi") box.append(field("名称", bind("name", preset?.label ?? "例如 公司网关")));
    if (!preset) {
      const url = bind("baseUrl", f.driver === "claude" ? "https://api.example.com/anthropic" : "https://api.example.com/v1");
      url.onchange = () => { f.models = null; render(); };
      box.append(field("地址", url, f.driver === "codex" ? "要支持 Responses 接口，一般以 /v1 结尾" : f.driver === "claude" ? "要兼容 Claude 的 Messages 接口，不带 /v1" : "一般以 /v1 结尾"));
      if (insecure(f.baseUrl)) box.append(banner("warning", "这是 http 地址，key 会不加密地发过去。只在你信任的内网里用。"));
    }
    const keyField = field("API key", bind("apiKey", f.hasKey ? "已保存，留空表示不改" : "粘贴 key", "password"));
    if (preset) { const a = el("a", "ai-link", `去 ${preset.label} 获取`); a.href = preset.keyUrl; a.target = "_blank"; a.rel = "noopener"; keyField.append(a); }
    box.append(keyField);
    const models = f.models ?? preset?.models ?? [];
    const list = el("datalist"); list.id = "aiModels";
    for (const id of models) { const o = el("option"); o.value = id; list.append(o); }
    const modelInput = (name, hint) => { const i = bind(name, hint); i.setAttribute("list", "aiModels"); return i; };
    box.append(field(pi ? "默认模型" : "默认模型（可不填）", modelInput("model", "模型编号"), models.length ? `有 ${models.length} 个可选，输入可筛选；每个会话还能单独换` : "测试连接后可以从列表里选"), list);
    if (f.driver === "claude") {
      const grid = el("div", "ai-grid");
      for (const [k, label] of TIERS) grid.append(field(label, modelInput(k, "跟默认模型")));
      box.append(details("模型对应（可选）", el("p", "s-note", "Claude Code 内部会按 Opus、Sonnet、Haiku 分派任务，这里指定各用接口的哪个模型。"), grid));
    }
    if (f.test) box.append(banner(f.test.kind, f.test.text));
    const line = el("div", "s-form-actions");
    const test = button(busy(key, "test") ? "测试中…" : "测试连接", "secondary", async () => {
      ui.busy = `${key}:test`; f.test = null; render();
      try {
        f.models = await call("aiProbeEndpoint", f.driver, payload(f), f.id ?? undefined);
        f.test = f.models.length ? { kind: "success", text: `连接成功，找到 ${f.models.length} 个模型` } : { kind: "warning", text: "连接成功，但接口没列出模型，请手动填写" };
      } catch (e) { f.test = { kind: "danger", text: e.message }; }
      ui.busy = null; render();
    });
    const save = button(busy(key, "save") ? "保存中…" : "保存", "primary", async () => {
      ui.busy = `${key}:save`; render();
      try {
        const { note } = await call("aiSaveEndpoint", f.driver, payload(f), f.id ?? undefined);
        ui.form = null; toast(note ? `已保存。没取到模型列表：${note}` : "已保存");
      } catch (e) { f.test = { kind: "danger", text: e.message }; }
      ui.busy = null; render();
    });
    test.disabled = save.disabled = !!ui.busy;
    line.append(button("取消", "ghost", () => { ui.form = null; render(); }), test, save);
    box.append(line);
    return box;
  }

  // ── 加账号 ───────────────────────────────────────────────────
  function addAccount(d) {
    const a = ui.adding, box = el("div", "s-editor");
    const name = textInput(a.name, "例如 工作、个人"); name.oninput = () => { a.name = name.value; };
    const home = textInput(a.home, "留空就由 Komo 建一个"); home.oninput = () => { a.home = home.value; };
    box.append(el("h4", null, `添加 ${d.title} 账号`), field("名称", name, "和现有账号同时登录，互不影响。"),
      details("已有登录目录？", field(d.id === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME", home)));
    if (ui.note[`add:${d.id}`]) box.append(banner("danger", ui.note[`add:${d.id}`]));
    const line = el("div", "s-form-actions");
    line.append(button("取消", "ghost", () => { ui.adding = null; render(); }), actButton(`add:${d.id}`, "add", "添加并登录", "primary", async () => {
      const id = await call("aiAddAccount", d.id, { name: a.name, home: a.home });
      ui.adding = null;
      if (kit.snapshot().engines.find((e) => e.id === id)?.login !== "signed-in") await call("aiSignIn", id);
    }));
    box.append(line);
    return box;
  }

  async function scan() {
    if (ui.scanning) return;
    ui.scanning = true; render();
    try { await call("scanCodingAgents"); } catch (e) { toast(e.message); }
    ui.scanning = false; render();
  }

  function page(S) {
    const out = [], shown = S.engines.filter((e) => !e.hidden);
    const active = shown.find(e => e.id === S.engine);
    const refresh = button(ui.scanning ? "检测中…" : "重新检测", "ghost", scan);
    refresh.disabled = ui.scanning;
    if (active) {
      const current = group("当前对话", "", refresh);
      current.append(card(engineRow(S,active)));
      out.push(current);
    } else out.push(refresh);
    for (const d of DRIVERS) {
      const g = group(d.title, "");
      const rows = shown.filter((e) => e !== active && e.driver === d.id).map((e) => engineRow(S, e));
      if (ui.adding?.driver === d.id) rows.push(addAccount(d));
      if (ui.form && !ui.form.id && ui.form.driver === d.id) rows.push(formPane());
      const foot = el("div", "ai-foot");
      const add = (text, run) => { const b = el("button", "m-act"); b.type = "button"; b.append(icon("plus", 14), text); b.onclick = run; foot.append(b); };
      if (S.engines.find((e) => e.id === d.id)?.state !== "missing") {
        add("添加账号", () => { ui.adding = { driver: d.id, name: "", home: "" }; ui.form = null; render(); });
        add("接别的接口", () => openForm(d.id));
      }
      g.append(card(...rows, ...(foot.childElementCount ? [foot] : [])));
      out.push(details(d.title + " · 账号与接口",g));
    }
    const api = group("API 服务", "通过 API 密钥连接模型服务。");
    const rows = shown.filter((e) => e !== active && e.driver === "pi").map((e) => engineRow(S, e));
    if (ui.form && !ui.form.id && ui.form.driver === "pi") rows.push(formPane());
    const foot = el("div", "ai-foot"), b = el("button", "m-act"); b.type = "button"; b.append(icon("plus", 14), "添加服务"); b.onclick = () => openForm("pi"); foot.append(b);
    api.append(card(...rows, foot));
    out.splice(1,0,details("API 服务",api));
    const hidden = S.engines.filter((e) => e.hidden);
    if (hidden.length) {
      const g = group("已隐藏", "不出现在模型菜单里，登录和设置都还在。");
      g.append(card(...hidden.map((e) => row({ lead: logo(e), title: e.label, sub: statusOf(e), control: button("重新显示", "secondary", () => act(e.id, "hide", () => call("aiHide", e.id, false))), cls: "tall" }))));
      out.push(g);
    }
    return out;
  }
  return { page };
}
