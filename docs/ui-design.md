# UI 设计规范（反 AI 味）

本文件对 Aether 仓库内**所有** UI 产出（`app/src/` 下的组件、页面、样式；TUI 不受排版部分约束但同样禁止花活）具有约束力。任何 AI agent 生成或修改界面代码前必须读本文件；把每个"禁止"当作硬规则，把每个"必须"当作验收项。

原则一句话：**默认值 = 没选择 = AI 味。每个视觉决定都必须是有意的。**

## 一、硬性禁止（P0，出现即返工）

1. **渐变紫/靛蓝→蓝**：`bg-gradient-to-br from-indigo-500 to-purple-600` 这类（以及 violet/purple 系强调色，如 `#6C63FF`、`#8B5CF6`）。渐变只允许**同一色相的深浅过渡**，且必须有主题依据。
2. **渐变文字标题**：`bg-clip-text text-transparent bg-gradient-to-r ...`。标题必须是纯色。
3. **无脑毛玻璃**：`backdrop-blur` / `backdrop-filter: blur()` 只允许用于真实层叠场景（导航压在滚动内容上）；普通卡片/面板/弹窗一律用**不透明**背景。新代码禁止新增半透明 surface（`rgba(...,0.7)` 类背景 + blur 的组合）。
4. **默认模板味**：不换字的 shadcn/zinc/slate 默认主题、默认 `--radius`、默认蓝按钮（`bg-blue-500`/`bg-blue-600`）、默认 `Inter`/`system-ui` 全站一个字体、Lucide 默认图标 + 圆角方块底（icon-in-chip）。
5. **大圆角 + 大阴影全家桶**：`rounded-2xl`/`rounded-3xl` + `shadow-lg`/`shadow-xl` 铺满所有卡片。圆角分级见下，阴影只表层级。
6. **彩色发光阴影**：`shadow-indigo-500/50` 这类。阴影用中性色。
7. **emoji 当图标**：导航、按钮、功能列表里用 emoji 顶替图标。emoji 只允许出现在用户生成的文本内容里。
8. **箭头字符粘在文案上**：按钮/链接文案里写 `→` `←`。需要方向提示用真实图标组件。
9. **营销式空话**：`Elevate your workflow`、`无缝`、`强大`、`best-in-class` 这类。写具体做什么。
10. **「✨ 新品」胶囊徽章**、左侧彩色条装饰卡片、均匀的 1-2-3 步骤图。

## 二、主题与颜色纪律

- 颜色一律走 `app/src/utils/theme.ts` 的 CSS 变量（`--bg-primary`、`--accent`、`--border`、`--text-*`、`--content-bg`…），**禁止**在组件里硬编码十六进制色值；新增主题色先加 token。
- 60/30/10：一个主导背景色、一个次级色、一个强调色（`--accent`）只用于需要强调的地方。
- 强调色必须与品牌/语义绑定（动作、选中、链接），**不许**"因为好看"选紫色。
- 深色主题正文对比度 ≥ AA（至少 `#A0A0C0` 级别），禁止灰底灰字。
- `--shadow-card` 之外的阴影必须解释用途。

## 三、圆角 / 阴影 / 边框

- 圆角分级：控件 6px、卡片/面板 10px、弹窗 12px。**超过 12px 必须写注释说明理由**。圆形（999px）只用于头像/开关。
- 阴影 = 层级：浮层 > 卡片 > 平面。平面元素不要阴影。
- 边框用 `--border`；禁止用"白 10% 描边"（`border-white/10`）区分深色卡片——用真实色阶。

## 四、组件状态（缺一不可）

每个可交互元素必须有：`:hover`、`:focus-visible`（键盘焦点可见）、`:active`、`:disabled` 样式和过渡。表单必须有 error/loading/empty 态。**没有状态的组件 = 返工。**

## 五、排版

- 标题/正文/辅助文字三级字号与字重必须成体系，禁止全站一个字号一个粗细。
- 展示性字体用在标题，正文用干净的无衬线；**不要**标题里夹一个斜体衬线单词当装饰（"The *modern* way"）。
- 眉题（大写字母间距小标签）克制使用，不要每节一个。
- 代码/数据用等宽字体（`--ds-font-family-code` 类 token）。

## 六、布局（这是桌面工作台，不是营销页）

- 密度优先、信息层级优先；**禁止**把工作台页面当 landing page 做（居中 hero、徽章+大标题+三个按钮的组合）。
- 禁止三张一模一样的图标功能卡、四列默认页脚、无差别 `container mx-auto` 套娃。宽度是工具不是常量。
- 同一列表/卡片组里，尺寸与密度可以也应该有差异（由内容重要性决定），但间距要有节奏，不要全部等距。

## 七、动效

- **统一 token（`app/src/index.css`）**：`--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`（进出场/按压）、`--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)`（屏内位移）、`--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)`（面板展开）；时长刻度 `--dur-press: 120ms` / `--dur-fast: 150ms` / `--dur-base: 200ms` / `--dur-panel: 240ms`。
- 只对 GPU 属性（`transform`、`opacity`）与语义色做过渡，**禁止** `transition: all`、`scale(0)` 入场与 `ease-in`。
- Popover 从触发源缩放（如 `.popover-enter-tr` 使用 `transform-origin: top right`）；弹窗保持居中。
- 按钮与列表项提供克制的按压反馈（`active:scale-[0.95~0.985]`），拖拽缩放期间切为 `transition-none`。
- 高频键盘操作（切 tab / 快捷键触发）不做装饰性动画；所有动画在 `prefers-reduced-motion: reduce` 下必须停用位移/缩放（`motion-reduce:transform-none`）。
- 禁止"所有区块同一个 fade-up 入场"、禁止到处微交互。
- **桌面端流体转场（Fluid Transitions，零新依赖）**：
  - **空间景深舞台（Spatial Depth Stage）**：低频浮层/抽屉（`BtwDrawer`、`CheckpointTimelineDrawer`、`HandoffModal`、`PermissionDialog`）打开时，主工作区容器（`.spatial-stage`）仅做轻度不透明度退后（`opacity: 0.92`，避免对整棵包含虚拟列表的 DOM 树做 `scale` 触发 Electron 整窗纹理重采样）；所有 `position: fixed` 浮层仍挂载在 `.spatial-stage` 之外，严禁被祖先 `transform` 捕获包含块。
  - **非对称退场挂载（Presence）**：用 `usePresence(open, exitMs)` 让关闭中的浮层保持挂载并按更快节奏退出（入场 `200–240ms`，退场 `150–160ms`，退出期加 `inert` 与 `pointer-events: none`）；若退场中途重开则直接打断回正，不重置动画。
  - **0.3× 视差钻入 / 返回**：列表 ↔ 详情（如 `AgentsTasksPanel` ↔ `SubagentDetailView`）保留底层列表挂载与滚动位置，详情从右侧 `translateX(14%)` 滑入，底层同步轻退 `-12px` 并微暗（`opacity: 0.72`）。
  - **高频键盘操作零动画豁免**：`CommandPalette`（`Ctrl+K`）与快捷键面板保持瞬开瞬关。
  - **Electron 帧率卫生（对齐 Alma）**：禁止在滚动容器上直接挂 `mask-image`（改用顶部/底部 `position: absolute` 渐变遮罩层淡入淡出，参考 Alma `sbScrollFades`）；禁止在 `onPointerMove` 内调 `getBoundingClientRect()`；禁止侧边栏/抽屉动画 `width` 触发全窗重排；浮层遮罩一律去掉 `backdrop-filter: blur`（参考 Alma `chatview_list.go`）；窗口失焦时暂停 `.thinking-shimmer`。

## 八、文案

- 按钮写动作（"保存更改"不是"提交"），动作名全流程一致（"发布"按钮 → "已发布" toast）。
- 错误信息说清楚发生了什么、怎么修；空状态是行动邀请。
- 具体 > 聪明 > 空洞。

## 九、AI 生成/修改 UI 的验收清单（提交前逐条过）

1. 没有渐变紫/渐变标题/毛玻璃/彩色发光阴影（grep 也查一遍）
2. 没有硬编码色值，全部走 theme token（强调按钮前景统一用 `--accent-fg`，严禁写死 `text-white`）
3. 圆角 ≤ 12px（或注释了理由）
4. hover / focus-visible / active / disabled 全齐
5. loading / error / empty 三态全齐
6. 没有 emoji 图标、没有 `→` 字符、没有 lucide 圆角方块 chip
7. 浅/深色模式对比度达标（浅色代码块 token 均需满足 WCAG AA ≥ 4.5:1）
8. 布局不是模板骨架（三卡同款/居中 hero 套件）
9. 动效克制、使用统一 `--ease-*`/`--dur-*` token 且尊重 reduced-motion
10. 文案具体、无空洞形容词

## 十、存量代码与当前主题体系

- 核心三套主主题已升级为非模板配色：`light` **暖纸墨稿（Archival Atelier）**、`dark` **暖炭黄铜（Obsidian Foundry）**、`postdigital` **瑞士工图（Drafting Ledger）**，另保留 `blue` / `retro` / `metalheart` / `auto`。
- 现有代码中的旧模式（如 `--glass-*`/`--content-*-trans` 半透明 token）允许暂存，但**任何一次改动经过这些文件时必须顺手修正或标注 TODO**，不允许继续新增。

## 参考

- 定量间距 / 控件高度 / 容器查询断点 / 视觉截图验收：[`DESIGN.md`](../DESIGN.md)（配合内置 Skill [`app/skills/ui-design/SKILL.md`](../app/skills/ui-design/SKILL.md)、[`app/skills/diagram-design/SKILL.md`](../app/skills/diagram-design/SKILL.md) 与 `npm run audit:ui`）
- Microsoft Fluent 2（4px 网格与 Windows 桌面密度）: https://fluent2.microsoft.design/layout
- IBM Carbon Design System（2px–64px 间距刻度）: https://carbondesignsystem.com/building-blocks/foundations/spacing/overview
- affectUI（Trace Waterfall / Context Map / Container Queries 参考）: https://github.com/flohoeller/affectui
- jakubkrehel/skills（界面工程微细节：同心圆角、滚动隔离、主题切换抑制、a11y、i18n 弹性布局）: https://github.com/jakubkrehel/skills
- Archify & diagram-design（自包含 HTML/SVG 架构与编辑风图解规范）: https://github.com/tt-a1i/archify , https://github.com/cathrynlavery/diagram-design
- AI UX Playground（Agent 工具调用与权限审批双状态机参考）: https://aiuxplayground.com/
- AI 味特征目录（本规范的直接依据）：`avoid-ai-design` skill 的 `references/ai-tells-catalog.md`
- Anthropic 前端美学指引: https://platform.claude.com/cookbook/coding-prompting-for-frontend-aesthetics
- 设计 slop 研究: https://adriankrebs.ch/blog/design-slop/
