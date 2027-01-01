/** 工具的参数和执行逻辑仍由 ToolDef 管。这里仅决定分组、可发现性和每轮直接展示。 */
export const toolGroups = [
  { title:"基础", lazy:false, names:"get_time calculate skill_read memory delegate read_result search_result" },
  { title:"文件与网络", lazy:false, names:"ls find grep read edit write bash web_search web_fetch" },
  { title:"展示", lazy:false, names:"show_file show_chart" },
  { title:"读谱", lazy:false, names:"score_read song_read document_read backing_task chart_search" },
  { title:"自动化", lazy:true, names:"trigger trigger_info delete_trigger check_back wait_until list_waits cancel_wait daily_brief" },
  { title:"视频扒谱", lazy:true, names:"video_fetch song_search song_transcribe song_list song_stop song_edit song_rehear song_loop song_listen" },
  { title:"和弦伴奏", lazy:true, names:"ireal_search score_to_chart chart_create chart_write practice_open arrangement" },
  { title:"技能维护", lazy:true, names:"skill_save" },
];
const groups = new Map(toolGroups.flatMap(group => group.names.split(" ").map(name => [name,group] as const)));
export const groupOf = (tool:{name:string;source?:string}) => tool.source?.startsWith("mcp:") ? undefined : groups.get(tool.name);
const aliases: Record<string,string> = {
  trigger:"定时 每天 提醒 自动化 创建", trigger_info:"查询 计划 任务", delete_trigger:"删除 定时", check_back:"稍后 延迟 提醒", wait_until:"等待 文件 变化", list_waits:"查看等待", cancel_wait:"取消等待", daily_brief:"简报",
  video_fetch:"下载 视频 原件 文件库", song_search:"搜索 视频 找歌", song_transcribe:"视频 扒谱 吉他", song_list:"曲库 列表", song_stop:"停止扒谱", song_edit:"修改 指法", song_rehear:"重新听 重听 纠错", song_loop:"循环播放", song_listen:"听原声",
  score_to_chart:"录音 转换 伴奏谱 和弦谱", arrangement:"编配 改和弦 版本 试听 比较 按法", ireal_search:"本地 搜索 曲库 和弦谱", chart_create:"生成 伴奏 和弦谱", chart_write:"和弦 按法", practice_open:"伴奏 移调 速度 练习", skill_save:"保存技能"
};
export const searchHints = (tool:{name:string;source?:string}) => groupOf(tool) ? aliases[tool.name] ?? "" : "";
