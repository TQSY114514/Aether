// ─────────────────────────────────────────────────────────────────────────────
// app/src/components/chat/slashCommands.ts — Slash commands registry & actions
//
// Aligned with Hermes, Claude Code, Cursor, and OpenHands command architecture.
// Categorized into Agent & Control, Dev & Verification, and Session & Workflow.
// ─────────────────────────────────────────────────────────────────────────────

import { useStore } from '@/store'
import { t } from '@/utils/i18n'
import { showConfirm, showPrompt, showToast } from '@/components/ui/feedback'
import { getFeatureFlagFresh, setFeatureFlag } from '@/utils/featureFlags'
import { formatSessionAsMarkdown, downloadMarkdownFile } from '@/utils/exportMarkdown'
import type { AgentMode, EffortLevel } from '@/store/types'
import { runGoalSlashCommand } from './goalSlashAction'

export type { AgentMode }

export interface SlashCommand {
  id: string
  name: string
  description: string
  category: 'agent' | 'dev' | 'session'
  paramHint?: string
  argOptions?: string[]
  prompt?: string
  action?: (arg?: string) => Promise<void> | void
  requiresArg?: boolean
}

/**
 * Developer-centric slash commands catalog.
 * Categorized and actionable: commands with action execute directly;
 * commands with requiresArg auto-fill '/{id} ' so the user can supply parameters.
 */
export const DEFAULT_COMMANDS: SlashCommand[] = [
  // ── Agent & Control ────────────────────────────────────────────────────────
  {
    id: 'mode',
    name: t('slash.mode', '运行模式'),
    description: t('slash.mode_desc', '切换 Agent 模式（plan 只读规划、act 默认行动、yolo 全自动执行）'),
    category: 'agent',
    paramHint: '[plan|act|yolo]',
    argOptions: ['plan', 'act', 'yolo'],
    requiresArg: true,
    action: (arg) => {
      const store = useStore.getState()
      if (!arg || !arg.trim()) {
        store.triggerToast('/mode [plan|act|yolo]', 'info')
        return
      }
      const validModes: AgentMode[] = ['plan', 'act', 'explore', 'workspace', 'auto_review', 'unrestricted', 'ask', 'auto', 'yolo', 'off', 'auto_confirm', 'custom']
      const lower = arg.toLowerCase().trim() as AgentMode
      if (validModes.includes(lower)) {
        const canonical: AgentMode = ['plan', 'explore'].includes(lower)
          ? 'plan'
          : lower === 'yolo' || lower === 'unrestricted'
            ? 'yolo'
            : lower === 'off'
              ? 'off'
              : 'act'
        store.setAgentMode(canonical)
        store.triggerToast(t('cmd.set_mode') + ' ' + canonical, 'success')
      } else {
        store.triggerToast(t('slash.mode_unknown', arg.trim()), 'warning')
      }
    },
  },
  {
    id: 'effort',
    name: t('slash.effort', '思考预算'),
    description: t('slash.effort_desc', '调整思考深度预算（minimal 极简, low 浅思, medium 标准, high 深度, max 满血, off 关闭）'),
    category: 'agent',
    paramHint: '[minimal|low|medium|high|max|off]',
    argOptions: ['minimal', 'low', 'medium', 'high', 'max', 'off'],
    requiresArg: true,
    action: (arg) => {
      const store = useStore.getState()
      if (!arg || !arg.trim()) {
        store.triggerToast('/effort [minimal|low|medium|high|max|off]', 'info')
        return
      }
      const lower = arg.toLowerCase().trim()
      if (lower === 'off') {
        store.setThinkingEnabled(false)
        store.triggerToast(t('effort.off'), 'info')
      } else if (['minimal', 'low', 'medium', 'high', 'max'].includes(lower)) {
        store.setThinkingEnabled(true)
        store.setEffortLevel(lower as EffortLevel)
        store.triggerToast(t('cmd.set_effort') + ' ' + lower, 'success')
      } else {
        store.triggerToast(t('slash.effort_unknown', arg.trim()), 'warning')
      }
    },
  },
  {
    id: 'model',
    name: t('slash.model', '切换模型'),
    description: t('slash.model_desc', '按名称或关键词快速切换当前会话模型'),
    category: 'agent',
    paramHint: '[name]',
    requiresArg: true,
    action: (arg) => {
      const store = useStore.getState()
      if (!arg || !arg.trim()) {
        store.triggerToast('/model <name>', 'info')
        return
      }
      const sid = store.currentSessionId
      if (!sid) {
        store.triggerToast(t('chat.error.no_session', '请先新建或选择一个会话'), 'warning')
        return
      }
      const lowerArg = arg.toLowerCase().trim()
      const match = store.allModels.find(
        (m) => m.model_name.toLowerCase().includes(lowerArg) || m.display_name?.toLowerCase().includes(lowerArg)
      )
      if (match) {
        store.saveSessionConfig(sid, { providerId: match.provider_id, modelId: match.id })
        store.triggerToast(match.display_name || match.model_name, 'success')
      } else {
        store.triggerToast(t('slash.model_not_found', arg.trim()), 'warning')
      }
    },
  },
  {
    id: 'cd',
    name: t('slash.cd', '切换工作目录'),
    description: t('slash.cd_desc', '切换当前会话执行的工作目录 (cwd)'),
    category: 'agent',
    paramHint: '[path]',
    requiresArg: true,
    action: async (arg) => {
      const store = useStore.getState()
      if (!arg) {
        try {
          const picked = await window.electronAPI?.system?.pickDirectory?.()
          if (picked) {
            const resolved = await store.setSessionCwd(picked)
            store.triggerToast(t('slash.cd_success', resolved || picked), 'success')
          }
        } catch (e: any) {
          store.triggerToast(t('slash.cd_failed', e?.message || String(e)), 'error')
        }
        return
      }
      const target = arg.trim()
      try {
        const resolved = await store.setSessionCwd(target)
        store.triggerToast(t('slash.cd_success', resolved || target), 'success')
      } catch (e: any) {
        store.triggerToast(t('slash.cd_failed', e?.message || String(e)), 'error')
      }
    },
  },
  {
    id: 'poor',
    name: t('slash.poor', '穷鬼省流模式'),
    description: t('slash.poor_desc', '切换穷鬼省流模式：严格压制思考轮数至 8 轮，激进压缩上下文节省 Token'),
    category: 'agent',
    action: async () => {
      try {
        const current = await getFeatureFlagFresh('agent.poorMode', false)
        const next = !current
        const ok = await setFeatureFlag('agent.poorMode', next)
        if (!ok) {
          useStore.getState().triggerToast(t('slash.poor_failed', '切换穷鬼省流模式失败，请重试'), 'error')
          return
        }
        useStore.getState().triggerToast(
          next ? t('slash.poor_enabled', '穷鬼省流模式已开启：最大循环限制为 8 轮，激进压缩 Token') : t('slash.poor_disabled', '穷鬼省流模式已关闭：恢复标准预算'),
          next ? 'info' : 'success'
        )
      } catch {
        useStore.getState().triggerToast(t('slash.poor_failed', '切换穷鬼省流模式失败，请重试'), 'error')
      }
    },
  },
  {
    id: 'goal',
    name: t('slash.goal', '会话目标'),
    description: t('slash.goal_desc', '设置或控制当前会话持久目标（/goal <文本> | pause | resume | clear）'),
    category: 'agent',
    paramHint: '[<objective>|pause|resume|clear]',
    argOptions: ['pause', 'resume', 'clear'],
    requiresArg: true,
    action: runGoalSlashCommand,
  },

  // ── Dev & Verification ─────────────────────────────────────────────────────
  {
    id: 'doctor',
    name: t('slash.doctor', '系统自检'),
    description: t('slash.doctor_desc', '全面诊断系统运行环境、数据库、开发工具链与网络健康'),
    category: 'dev',
    action: async () => {
      const sid = useStore.getState().currentSessionId
      useStore.getState().triggerToast(t('slash.doctor_running', '正在执行系统与工作区自检...'), 'info')
      try {
        const rep = await window.electronAPI.system.doctor({ sessionId: sid || undefined })
        if (sid) {
          await window.electronAPI.message.addNormal({
            session_id: sid,
            role: 'assistant',
            content: rep.markdownReport,
            model_used: 'system:doctor',
          })
          await useStore.getState().loadMessages(sid)
          useStore.getState().triggerToast(t('slash.doctor_done', rep.summary.passes, rep.summary.warnings, rep.summary.failures), rep.overallStatus === 'healthy' ? 'success' : 'info')
        } else {
          showToast(t('slash.doctor_no_session', '请先新建或选择一个会话以查看自检报告'), { type: 'info' })
        }
      } catch (e: any) {
        useStore.getState().triggerToast(t('slash.doctor_failed', e.message || e), 'error')
      }
    },
  },
  {
    id: 'review',
    name: t('slash.review', '代码审查'),
    description: t('slash.review_desc', '对工作区改动或指定提交进行资深工程架构与安全审查'),
    category: 'dev',
    paramHint: '[focus]',
    action: (arg?: string) => {
      const store = useStore.getState()
      const sid = store.currentSessionId
      if (!sid) {
        showToast(t('slash.review_no_session', '请先选择或新建一个会话以发起代码审查'), { type: 'info' })
        return
      }
      const focus = (arg || '').trim()
      if (store.currentView !== 'chat' && store.currentView !== 'workspace') {
        store.setCurrentView('chat')
      }
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('aether:open-review-panel', {
            detail: { autoReview: true, focus: focus || undefined },
          })
        )
      }
    },
  },
  {
    id: 'test',
    name: t('slash.test', '运行测试'),
    description: t('slash.test_desc', '自动检测并执行项目测试套件，失败时可一键智能修复'),
    category: 'dev',
    paramHint: '[args]',
    action: async (arg?: string) => {
      const sid = useStore.getState().currentSessionId
      useStore.getState().triggerToast(t('slash.test_running', '正在执行项目测试套件...'), 'info')
      try {
        const rep = await window.electronAPI.chat.test({ args: arg, sessionId: sid || undefined })
        if (rep.ok || rep.passed) {
          useStore.getState().triggerToast(t('slash.test_passed', rep.command || '', rep.durationMs ?? 0), 'success')
          if (sid) {
            await window.electronAPI.message.addNormal({
              session_id: sid,
              role: 'assistant',
              content: `### 测试运行通过\n\n- **命令**: \`${rep.command || ''}\`\n- **耗时**: ${rep.durationMs || 0}ms\n\n\`\`\`\n${(rep.output || '').slice(-1000)}\n\`\`\``,
              model_used: 'system:test',
            })
            await useStore.getState().loadMessages(sid)
          }
        } else {
          if (rep.error && !rep.command) {
            useStore.getState().triggerToast(rep.error, 'info')
            return
          }
          useStore.getState().triggerToast(t('slash.test_failed', rep.command || ''), 'error')
          if (sid && rep.suggestedRepairPrompt) {
            useStore.getState().sendMessage(rep.suggestedRepairPrompt)
          }
        }
      } catch (e: any) {
        useStore.getState().triggerToast(t('slash.test_error', e?.message || String(e)), 'error')
      }
    },
  },
  {
    id: 'lint',
    name: t('slash.lint', '代码检查'),
    description: t('slash.lint_desc', '运行代码规范与类型检查器，失败时构建自动修复任务'),
    category: 'dev',
    paramHint: '[args]',
    action: async (arg?: string) => {
      const sid = useStore.getState().currentSessionId
      useStore.getState().triggerToast(t('slash.lint_running', '正在运行项目代码与类型检查...'), 'info')
      try {
        const rep = await window.electronAPI.chat.lint({ args: arg, sessionId: sid || undefined })
        if (rep.ok || rep.clean) {
          useStore.getState().triggerToast(t('slash.lint_passed', rep.command || '', rep.durationMs ?? 0), 'success')
          if (sid) {
            await window.electronAPI.message.addNormal({
              session_id: sid,
              role: 'assistant',
              content: `### 代码规范检查通过\n\n- **命令**: \`${rep.command}\`\n- **耗时**: ${rep.durationMs}ms\n\n未发现语法或类型错误。`,
              model_used: 'system:lint',
            })
            await useStore.getState().loadMessages(sid)
          }
        } else {
          if (rep.error && !rep.command) {
            useStore.getState().triggerToast(rep.error, 'info')
            return
          }
          useStore.getState().triggerToast(t('slash.lint_failed', '发现代码规范或类型告警，准备调用 Agent 修复...'), 'warning')
          if (sid && rep.suggestedRepairPrompt) {
            useStore.getState().sendMessage(rep.suggestedRepairPrompt)
          }
        }
      } catch (e: any) {
        useStore.getState().triggerToast(t('slash.lint_error', e.message || e), 'error')
      }
    },
  },
  {
    id: 'commit',
    name: t('slash.commit', '提交改动'),
    description: t('slash.commit_desc', '基于当前修改生成语义化信息并提交 Git'),
    category: 'dev',
    paramHint: '[msg]',
    action: async (arg?: string) => {
      const sid = useStore.getState().currentSessionId
      try {
        if (arg && arg.trim()) {
          const commitRes = await window.electronAPI.git.commit({ message: arg.trim(), sessionId: sid || undefined })
          if (commitRes.success) {
            useStore.getState().triggerToast(t('slash.commit_success', commitRes.commitHash || '', commitRes.message || ''), 'success')
          } else {
            useStore.getState().triggerToast(t('slash.commit_failed', commitRes.error || t('chat.unknown_error')), 'error')
          }
          return
        }
        const res = await window.electronAPI.git.craftCommitMessage({ sessionId: sid || undefined })
        if (!res.success) {
          showToast(t('slash.commit_no_changes', '工作区没有待提交的改动'), { type: 'info' })
          return
        }
        const msg = await showPrompt({
          title: t('slash.commit_prompt', '确认提交信息 (可修改)：'),
          defaultValue: res.suggestedMessage || '',
          confirmText: t('slash.commit', '提交改动'),
        })
        if (msg && msg.trim()) {
          const commitRes = await window.electronAPI.git.commit({ message: msg.trim(), sessionId: sid || undefined })
          if (commitRes.success) {
            useStore.getState().triggerToast(t('slash.commit_success', commitRes.commitHash || '', commitRes.message || ''), 'success')
          } else {
            useStore.getState().triggerToast(t('slash.commit_failed', commitRes.error || t('chat.unknown_error')), 'error')
          }
        }
      } catch (e: any) {
        useStore.getState().triggerToast(t('slash.commit_failed', e.message || e), 'error')
      }
    },
  },
  {
    id: 'undo',
    name: t('slash.undo', '撤销操作'),
    description: t('slash.undo_desc', '按最近一次检查点恢复文件并生成撤销提交'),
    category: 'dev',
    action: async () => {
      try {
        const res = await useStore.getState().undoLastAction()
        if (!res.ok) showToast(t('chat.undo_failed', res.error || t('chat.unknown_error')), { type: 'error' })
      } catch {
        showToast(t('chat.undo_failed', t('chat.unknown_error')), { type: 'error' })
      }
    },
  },

  // ── Session & Workflow ─────────────────────────────────────────────────────
  {
    id: 'compact',
    name: t('slash.compact', '压缩上下文'),
    description: t('slash.compact_desc', '智能压缩对话历史以节省 Token 预算'),
    category: 'session',
    action: async () => {
      const sid = useStore.getState().currentSessionId
      if (!sid) return
      try {
        const res = await window.electronAPI.chat.compact(sid)
        if (res.ok) {
          await useStore.getState().loadMessages(sid)
          useStore.getState().triggerToast(t('chat.compact_success', res.beforeCount ?? 0, res.afterCount ?? 0), 'success')
        } else {
          useStore.getState().triggerToast(res.error || t('chat.compact_unnecessary', '无需压缩或压缩失败'), 'info')
        }
      } catch (e: any) {
        useStore.getState().triggerToast(t('slash.compact_failed', String(e?.message || e)), 'error')
      }
    },
  },
  {
    id: 'clear',
    name: t('slash.clear', '清空历史'),
    description: t('slash.clear_desc', '清空当前会话的所有历史消息'),
    category: 'session',
    action: async () => {
      const sid = useStore.getState().currentSessionId
      if (!sid) {
        showToast(t('chat.error.no_session', '请先新建或选择一个会话'), { type: 'warning' })
        return
      }
      const ok = await showConfirm({
        title: t('slash.clear_confirm_title', '清空当前会话历史？'),
        description: t('slash.clear_confirm_desc', '将永久删除本会话内的所有消息记录，此操作不可撤销。'),
        confirmText: t('slash.clear_confirm_btn', '清空历史'),
        danger: true,
      })
      if (!ok) return
      try {
        await window.electronAPI.message.deleteAfter(sid, 0)
      } catch {
        showToast(t('slash.clear_failed', '删除失败，请重试'), { type: 'error' })
        return
      }
      await useStore.getState().loadMessages(sid)
      showToast(t('slash.clear_done', '已清空会话历史'), { type: 'info' })
    },
  },
  {
    id: 'handoff',
    name: t('slash.handoff', '交接新会话'),
    description: t('slash.handoff_desc', '提炼当前进展并编辑交接简报，创建干净的新会话'),
    category: 'session',
    paramHint: '[goal]',
    action: async (arg) => {
      const store = useStore.getState()
      if (!store.currentSessionId) return
      store.setHandoffOpen(true, (arg || '').trim())
    },
  },
  {
    id: 'fork',
    name: t('slash.fork', '分叉会话'),
    description: t('slash.fork_desc', '从当前节点分叉出独立会话分支'),
    category: 'session',
    action: async () => {
      const store = useStore.getState()
      const sid = store.currentSessionId
      if (!sid) return
      const newSid = await store.forkSession()
      if (newSid) {
        store.triggerToast(t('context_meter.fork_success', '会话分叉成功'), 'success')
      }
    },
  },
  {
    id: 'role',
    name: t('slash.role', '调度子代理'),
    description: t('slash.role_desc', '按指定角色触发子代理（/role <explore|explorer|implementer|build|review|research|debug|oracle|librarian|hunter|verifier> <任务>）'),
    category: 'agent',
    requiresArg: true,
    paramHint: '<role> <task>',
    argOptions: ['explore', 'explorer', 'build', 'implementer', 'review', 'research', 'debug', 'oracle', 'librarian', 'hunter', 'verifier'],
    action: async (arg) => {
      const SUPPORTED_ROLES = ['explore', 'explorer', 'build', 'implementer', 'review', 'research', 'debug', 'oracle', 'librarian', 'hunter', 'verifier']
      const trimmed = (arg || '').trim()
      const store = useStore.getState()
      if (!trimmed) {
        store.triggerToast(t('slash.role_available', SUPPORTED_ROLES.join(', ')), 'info')
        return
      }
      const spaceIdx = trimmed.search(/\s+/)
      const roleName = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase()
      const taskText = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx).trim()
      if (!SUPPORTED_ROLES.includes(roleName)) {
        store.triggerToast(t('slash.role_unknown', roleName, SUPPORTED_ROLES.join(', ')), 'error')
        return
      }
      if (!taskText) {
        store.triggerToast(t('slash.role_missing_task', roleName), 'info')
        return
      }
      if (!store.currentSessionId) return
      await store.sendMessage(
        `请立即调用 \`dispatch_subagent\` 工具（role="${roleName}"）完成以下委派任务，并将子代理执行结果整理回复：\n\n${taskText}`
      )
    },
  },
  {
    id: 'checkpoints',
    name: t('slash.checkpoints', '历史快照'),
    description: t('slash.checkpoints_desc', '打开历史回滚快照与检查点抽屉'),
    category: 'session',
    action: () => useStore.getState().setCheckpointsOpen(true),
  },
  {
    id: 'history',
    name: t('slash.checkpoints', '历史快照'),
    description: t('slash.checkpoints_desc', '打开历史回滚快照与检查点抽屉'),
    category: 'session',
    action: () => useStore.getState().setCheckpointsOpen(true),
  },
  {
    id: 'btw',
    name: t('slash.btw', '旁支提问'),
    description: t('slash.btw_desc', '打开只读旁支提问抽屉，不污染会话主历史'),
    category: 'session',
    action: () => useStore.getState().toggleBtw(),
  },
  {
    id: 'regenerate',
    name: t('slash.regenerate', '重新生成'),
    description: t('slash.regenerate_desc', '撤销最后一条回复并重新生成'),
    category: 'session',
    action: () => { useStore.getState().regenerate() },
  },
  {
    id: 'export',
    name: t('slash.export', '导出 Markdown'),
    description: t('slash.export_desc', '将当前会话导出为 Markdown 文件'),
    category: 'session',
    action: async () => {
      const store = useStore.getState()
      const sid = store.currentSessionId
      if (!sid) {
        showToast(t('chat.error.no_session', '请先新建或选择一个会话'), { type: 'warning' })
        return
      }
      const sess = store.sessions.find((s) => s.id === sid) || {
        id: sid,
        title: `Session #${sid}`,
        persona_id: null,
        created_at: new Date().toISOString(),
        pinned: 0,
        updated_at: new Date().toISOString(),
      }
      // Only reuse the store cache when every message belongs to this session;
      // a late loadMessages response from a previous session must not leak here.
      const cached = store.messages
      const cacheBelongs = cached.length > 0 && cached.every((m) => m.session_id === sid)
      let msgs: typeof cached
      if (cacheBelongs) {
        msgs = cached
      } else {
        try {
          msgs = await window.electronAPI.message.list(sid)
        } catch {
          showToast(t('slash.export_failed', '读取会话失败，未导出'), { type: 'error' })
          return
        }
      }
      const md = formatSessionAsMarkdown(sess, msgs, store.toolCallsByMessage)
      downloadMarkdownFile(`aether-session-${sid}-${(sess.title || 'chat').slice(0, 24)}`, md)
      showToast(t('slash.export_done', '已导出 Markdown 会话记录'), { type: 'success' })
    },
  },
  {
    id: 'help',
    name: t('slash.help', '指令帮助'),
    description: t('slash.help_desc', '列出所有支持的斜杠命令与快捷键说明'),
    category: 'session',
    action: () => {
      const sections: Array<[SlashCommand['category'], string]> = [
        ['agent', '#### 智能体与控制 (Agent & Control)'],
        ['dev', '#### 开发与验证 (Dev & Verification)'],
        ['session', '#### 会话与工作流 (Session & Workflow)'],
      ]
      const msg = [
        '### Aether 快捷指令指南',
        ...sections.flatMap(([cat, heading]) => [
          '',
          heading,
          ...DEFAULT_COMMANDS
            .filter((c) => c.category === cat)
            .map((c) => `- \`/${c.id}${c.paramHint ? ` ${c.paramHint}` : ''}\` — ${c.description}`),
        ]),
      ].join('\n')

      const sid = useStore.getState().currentSessionId
      if (sid) {
        return window.electronAPI.message.addNormal({
          session_id: sid,
          role: 'assistant',
          content: msg,
          model_used: 'system:help',
        }).then(() => {
          useStore.getState().loadMessages(sid)
        }).catch((err) => {
          showToast(err instanceof Error ? err.message : String(err), { type: 'error' })
        })
      } else {
        showToast(t('chat.error.no_session', '请先新建或选择一个会话'), { type: 'info' })
      }
    },
  },
  {
    id: 'insights',
    name: t('slash.insights', '会话洞察'),
    description: t('slash.insights_desc', '打开当前会话的规模评级、摩擦诊断与改进提示词建议'),
    category: 'session',
    action: () => {
      window.dispatchEvent(new CustomEvent('aether:open-insights'))
    },
  },
  {
    id: 'evolve',
    name: t('slash.evolve', '进化循环'),
    description: t('slash.evolve_desc', '打开 Evolution Loop 面板（需确认预算上限与允许模型列表）'),
    category: 'dev',
    paramHint: '[goal]',
    action: (arg) => {
      window.dispatchEvent(new CustomEvent('aether:open-evolve', { detail: { goal: arg || '' } }))
    },
  },
]

/**
 * Intercept and execute typed slash commands from composer input.
 * Also supports custom/recipe prompt commands when `commands` is supplied.
 */
export async function executeTypedSlashCommand(
  rawInput: string,
  setInput: (v: string) => void,
  commands: SlashCommand[] = DEFAULT_COMMANDS
): Promise<boolean> {
  const trimmed = rawInput.trim()
  if (!trimmed.startsWith('/')) return false

  const parts = trimmed.split(/\s+/)
  const cmdId = parts[0].slice(1).toLowerCase()
  const arg = parts.slice(1).join(' ').trim()

  const pool = commands.length > 0 ? commands : DEFAULT_COMMANDS
  const cmd = pool.find((c) => c.id.toLowerCase() === cmdId)
    || DEFAULT_COMMANDS.find((c) => c.id.toLowerCase() === cmdId)
  if (!cmd) return false

  if (cmd.action) {
    setInput('')
    await cmd.action(arg)
    return true
  }

  if (cmd.prompt) {
    const expanded = arg ? `${cmd.prompt.trimEnd()}\n\n${arg}` : cmd.prompt
    setInput(expanded)
    return true
  }

  return false
}
