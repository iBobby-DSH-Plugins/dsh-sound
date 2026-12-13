/**
 * dsh-sound — Host 半体
 *
 * 通过导出 Config 声明 Host 配置；Loader 负责发现 schema。
 * 浏览器继续使用 localStorage 保存声音偏好。
 *
 * 命名空间值结构（schemas 已含默认值）：
 * {
 *   enabled: boolean              // 总开关
 *   quietCurrent: boolean         // 当前正在查看的会话完成时不响铃
 *   ignoreSubagent: boolean       // 忽略全部子代理（subagent）事件
 *   masterVolume: number          // 全局音量 0..1，与每类事件音量相乘（默认 1）
 *   completionSound: string       // 完成铃声（回合结束）
 *   queuedSound: string           // 正常结束但队列里还有人类消息（默认 queued，主 agent 专属）
 *   stoppedSound: string          // 用户主动停止（默认 none，可单独配置）
 *   approvalSound / questionSound / planReviewSound /
 *   goalBlockedSound / failureSound: string   // 五类注意事件专属声音
 *   completionVolume / queuedVolume / approvalVolume / ... : number  // 每类事件独立音量 0..1
 *   subagentCompletionSound / ... / subagentFailureSound: string  // 子代理七类事件声音（默认 none）
 *   subagentCompletionVolume / ... / subagentFailureVolume: number // 子代理七类事件独立音量 0..1
 * }
 * 声音值：内置键（finished|queued|attention|failed|ding|chime|bell|complete|success|none）、'local'（本地文件待选）、
 * 'data:…'（内嵌数据 URL）、'audio:<id>'（IndexedDB 音频库引用）。
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { NotifySoundConfig } from './protocol.js'
export type { NotifySoundConfig } from './protocol.js'

export const name = 'dsh-sound'
export const inject: string[] = []

export const Config: z<NotifySoundConfig> = z.object({
  enabled: z.boolean().default(true),
  quietCurrent: z.boolean().default(false),
  ignoreSubagent: z.boolean().default(false),
  masterVolume: z.number().min(0).max(1).default(1),
  completionSound: z.string().default('finished'),
  queuedSound: z.string().default('queued'),
  stoppedSound: z.string().default('none'),
  approvalSound: z.string().default('attention'),
  questionSound: z.string().default('attention'),
  planReviewSound: z.string().default('attention'),
  goalBlockedSound: z.string().default('attention'),
  failureSound: z.string().default('failed'),
  completionVolume: z.number().min(0).max(1).default(1),
  queuedVolume: z.number().min(0).max(1).default(1),
  stoppedVolume: z.number().min(0).max(1).default(1),
  approvalVolume: z.number().min(0).max(1).default(1),
  questionVolume: z.number().min(0).max(1).default(1),
  planReviewVolume: z.number().min(0).max(1).default(1),
  goalBlockedVolume: z.number().min(0).max(1).default(1),
  failureVolume: z.number().min(0).max(1).default(1),
  subagentCompletionSound: z.string().default('none'),
  subagentStoppedSound: z.string().default('none'),
  subagentApprovalSound: z.string().default('none'),
  subagentQuestionSound: z.string().default('none'),
  subagentPlanReviewSound: z.string().default('none'),
  subagentGoalBlockedSound: z.string().default('none'),
  subagentFailureSound: z.string().default('none'),
  subagentCompletionVolume: z.number().min(0).max(1).default(1),
  subagentStoppedVolume: z.number().min(0).max(1).default(1),
  subagentApprovalVolume: z.number().min(0).max(1).default(1),
  subagentQuestionVolume: z.number().min(0).max(1).default(1),
  subagentPlanReviewVolume: z.number().min(0).max(1).default(1),
  subagentGoalBlockedVolume: z.number().min(0).max(1).default(1),
  subagentFailureVolume: z.number().min(0).max(1).default(1),
})

// The Loader discovers Config directly. Browser sound preferences remain
// browser-owned; no settings-service registration or migration is required.
export function apply(ctx: Context): void
export function apply() {}
