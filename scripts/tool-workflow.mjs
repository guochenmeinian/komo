// Run with node --import tsx scripts/tool-workflow.mjs. Build definitions only, no tool execution.
import {systemParts} from '../src/harness/prompts/system.ts';
import {studyGuidance} from '../src/runtime/study.ts';
import {turnContext} from '../src/harness/context.ts';
import {BUILTIN_TOOLS,toTool} from '../src/tools/tool.ts';
import {showTools} from '../src/tools/show.ts';
import {workspaceTools} from '../src/tools/workspace.ts';
import {webTools} from '../src/tools/web.ts';
import {bashTool} from '../src/tools/shell.ts';
import {memoryTool} from '../src/runtime/hindsight.ts';
import {scheduleTools} from '../src/runtime/schedule.ts';
import {briefTool} from '../src/runtime/brief.ts';
import {Delegation} from '../src/runtime/delegation.ts';
import {skillTools} from '../src/memory/skills.ts';
import {musicDesk} from '../src/music/desk.ts';
import {songTools} from '../src/music/tools.ts';
import {listedTools} from '../src/mcp/agents/bridge.ts';
import {toolGroups,groupOf} from '../src/tools/catalog.ts';
import fs from 'node:fs';

const opts={workspace:'/example/workspaces/session',otherFiles:'/example/workspaces',music:true,shell:true,bridged:true,brief:true,search:true};
const ws={cwd:opts.workspace,dataDir:'/example'};
const native=[...workspaceTools(ws),bashTool(ws),...webTools({TAVILY_API_KEY:'placeholder'})].filter(Boolean);
const shared=[...BUILTIN_TOOLS,...showTools({cwd:()=>ws.cwd,dataDir:ws.dataDir}),...skillTools({}),
  ...scheduleTools({scheduler:{timeZone:'Asia/Shanghai'},target:()=>({})}),...musicDesk().tools(()=>''),...songTools({}),
  memoryTool(()=>undefined),briefTool({}),new Delegation().tool()];
const all=[...native,...shared], listed=[...native,...listedTools(shared)];
const size = tools=>JSON.stringify(tools.map(toTool)).length;
const before=size(all),after=size(listed);
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const detail=(l,s)=>'<details><summary>'+esc(l)+'</summary><pre>'+esc(s)+'</pre></details>';
const group=(name,tools)=>'<section><h3>'+name+' · '+tools.length+'</h3>'+tools.map(t=>detail(t.name,JSON.stringify(toTool(t),null,2))).join('')+'</section>';
const html=`<!doctype html><html lang="zh-CN"><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Komo · 工具与提示词</title><style>
body{max-width:940px;margin:5vh auto;padding:0 5%;font:16px/1.7 system-ui;color:#183635;background:#f6f7f2}
h1,h2{letter-spacing:-.03em}h2{margin-top:36px}small,b{color:#137364}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}article,details{padding:16px;background:white;border:1px solid #dae3df;border-radius:12px}
article{font-size:14px}article b{display:block;font-size:17px}aside{text-align:center;padding:10px;color:#236257}
header{background:#143f39;color:white;padding:14px 20px;border-radius:12px;text-align:center}
summary{cursor:pointer;font-weight:600}details{margin-bottom:5px;padding:8px 14px}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.6 monospace}input{box-sizing:border-box;padding:12px;width:100%;font:inherit;border:1px solid #93ada8;border-radius:10px}
@media(max-width:650px){.grid{grid-template-columns:1fr}}</style>
<small>KOMO　 /　 DESKTOP　 /　 PI</small><h1>每轮对话带哪些工具？</h1>
<p>示例启用音乐、记忆、委派、简报和搜索，不接入第三方 MCP。按相同功能比较工具定义，统计 JSON 字符数，不包含提示词、历史和工具返回。</p>
<div class=grid><article><b>${all.length} → ${listed.length} 项</b>首轮工具数，含两个查找和调用入口</article><article><b>${before} → ${after} 字符</b>工具定义缩短 ${Math.round(100*(1-after/before))}%</article><article><b>${all.filter(t=>groupOf(t)?.lazy).length} 项按需提供</b>运行时保留原工具，模型需要时才取参数</article></div>
<h2>从输入到结果</h2><header>用户消息 + 历史 + 本轮上下文 + 按配置提供的工具</header><aside>↓　模型选择调用方式</aside>
<div class=grid><article><b>当前 Markdown</b>发送前保存文件，附上路径。read 读取 → edit 局部修改 → read 校验。</article>
<article><b>音乐与自动化</b>find_tool 查 ireal_search 等定义 → use_tool 传入工具名和参数。</article>
<article><b>第三方应用</b>只选会话启用的工具。MCP 定义合计达到 20,000 字符才按需展开。</article></div>
<aside>↓　解析真实工具名 → 参数与权限检查 → 执行 → 结果返回模型 ↺</aside>
<header>回复用户 · 保存会话 · 按配置处理记忆</header>
<h2>工具目录</h2><input placeholder="搜索分类、工具名或参数" aria-label="搜索工具"><main>`+
toolGroups.map(g=>group(g.title+(g.lazy?' / 按需':' / 直接'), all.filter(t=>groupOf(t)===g))).join('')+
group('工具桥 / 直接',listed.filter(t=>!all.includes(t)))+
'</main><h2>Prompt 原文</h2>'+systemParts(opts).filter(p=>p.text).map(p=>detail(p.label,p.text)).join('')+
detail('引用资料附加规则',studyGuidance)+detail('动态上下文示例',turnContext({now:new Date(),timeZone:'Asia/Shanghai',notes:'/example/Notes',skills:'- score-to-chart',open:'open song: [example]',recalled:'Hindsight: [example]'}))+
detail('技能示例 · score-to-chart',fs.readFileSync('skills/score-to-chart/SKILL.md','utf8'))+
`<script>document.querySelector('input').oninput=e=>{const q=e.target.value.trim().toLowerCase();for(const s of document.querySelectorAll('section')){for(const d of s.querySelectorAll('details'))d.hidden=!(s.firstChild.textContent+d.textContent).toLowerCase().includes(q);s.hidden=!s.querySelector('details:not([hidden])')}}</script></html>`;
fs.mkdirSync('output',{recursive:true});
fs.writeFileSync('output/komo-workflow.html',html);
console.log({all:all.length,listed:listed.length,before,after});
