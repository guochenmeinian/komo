/**
 * 有哪些引擎实例可用，每个会话在上面选了什么模型。
 *   实例    codex、claude-1a2b3c4d、pi-9f8e7d6c……；Pi 的实例由 komo 按接的模型自己建
 *   选择    会话自己记一份；engine-models.json 记每个引擎最近一次选的，新会话从那里开始
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { EngineChoice, EngineModel, ProviderInstance } from "../engines/contract.js";
import { piDriver } from "../engines/pi.js";
import type { Brain } from "../harness/model.js";
import { driverOf, ENGINE_LABELS, type EngineId } from "../shared/engine-id.js";
import type { ToolDef } from "../tools/tool.js";
import type { Session } from "./session.js";

/** 一个 Pi 实例接的模型：默认用 brain，会话另选了模型就用 brainFor */
export interface PiProvider {
  label?: string;
  brain: Brain;
  brainFor?: (model: string) => Brain;
  listModels?: () => Promise<EngineModel[]>;
}

export type ChoiceChange = { [K in keyof EngineChoice]?: EngineChoice[K] | null };

export interface EngineRegistryOptions {
  engines?: Partial<Record<EngineId, ProviderInstance>>;
  /** 默认的 Pi 接的模型 */
  brain?: Brain;
  choicesFile: string;
  /** Pi 在某个工作目录里能用的工具 */
  piTools: (cwd: string) => ToolDef[];
}

export class EngineRegistry {
  readonly engines: Partial<Record<EngineId, ProviderInstance>>;
  private readonly pis = new Map<EngineId, PiProvider>();
  private readonly modelLists = new Map<EngineId, Promise<EngineModel[]>>();

  constructor(private readonly o: EngineRegistryOptions) {
    this.engines = { ...o.engines };
    if (o.brain) {
      this.pis.set("pi", { brain: o.brain });
      this.engines.pi ??= this.piInstance("pi", { brain: o.brain });
    }
  }

  // ── 实例 ─────────────────────────────────────────────────────────

  private piInstance(id: EngineId, p: PiProvider) {
    return piDriver.create({
      id, label: p.label, listModels: p.listModels, tools: (input) => this.o.piTools(input.cwd), brainFor: (model) => pick(p, model),
    });
  }

  labelOf(engine: EngineId) { return this.engines[engine]?.displayName ?? ENGINE_LABELS[driverOf(engine) ?? "pi"]; }

  setInstance(id: EngineId, instance: ProviderInstance | undefined) {
    void this.engines[id]?.dispose();
    if (instance) this.engines[id] = instance;
    else delete this.engines[id];
    this.modelLists.delete(id);
  }

  setPi(id: EngineId, provider: PiProvider | undefined) {
    if (provider) this.pis.set(id, provider);
    else this.pis.delete(id);
    this.setInstance(id, provider && this.piInstance(id, provider));
  }

  get backgroundBrain(): Brain | undefined { return (this.pis.get("pi") ?? this.pis.values().next().value)?.brain; }

  /** 一个 Pi 实例用某个模型时的 brain；不是 Pi 就是 undefined */
  brainFor(engine: EngineId, model?: string): Brain | undefined {
    const p = this.pis.get(engine);
    return p && pick(p, model);
  }

  listModels(engine: EngineId): Promise<EngineModel[]> {
    const adapter = this.engines[engine]?.adapter;
    if (!adapter?.listModels) return Promise.resolve([]);
    let list = this.modelLists.get(engine);
    if (!list) {
      list = adapter.listModels();
      list.catch(() => this.modelLists.delete(engine));
      this.modelLists.set(engine, list);
    }
    return list;
  }

  // ── 模型、推理强度、快速档 ───────────────────────────────────────

  /** 每个引擎最近一次的选择；老文件里只存了模型名 */
  get choices(): Partial<Record<EngineId, EngineChoice>> {
    try {
      const raw = JSON.parse(readFileSync(this.o.choicesFile, "utf8")) as Record<string, string | EngineChoice>;
      return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === "string" ? { model: v } : v]));
    } catch { return {}; }
  }

  /** 这个会话在这个引擎上的选择；还没选过就是最近一次的 */
  choiceOf(engine: EngineId, session: Session): EngineChoice { return session.choiceFor(engine) ?? this.choices[engine] ?? {}; }

  /** 换了模型又没说推理强度时，推理强度回到默认：各模型支持的档位不一样 */
  setChoice(engine: EngineId, change: ChoiceChange, session: Session) {
    const before = this.choiceOf(engine, session);
    const given = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
    const next: Record<string, unknown> = { ...before, ...given };
    if ("model" in given && !("effort" in given) && given.model !== before.model) delete next.effort;
    const choice = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== null && v !== undefined)) as EngineChoice;
    writeFileSync(this.o.choicesFile, JSON.stringify({ ...this.choices, [engine]: choice }, null, 2));
    session.setChoice(engine, choice);
  }

  /** 这一轮实际用的：没选模型时取引擎列表里标了默认的那个，不让引擎自己的配置挑一个账号用不了的 */
  async choiceForTurn(engine: EngineId, session: Session): Promise<EngineChoice> {
    const choice = this.choiceOf(engine, session);
    if (choice.model || driverOf(engine) === "pi") return choice;
    const fallback = (await this.listModels(engine).catch(() => [])).find((m) => m.isDefault)?.id;
    return { ...choice, ...(fallback && { model: fallback }) };
  }
}

const pick = (p: PiProvider, model?: string) => model && p.brainFor && model !== p.brain.model.id ? p.brainFor(model) : p.brain;
