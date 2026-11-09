/**
 * 桌宠交互契约（dist/ui/pages.js petPageHTML + electron 壳 IPC 面）。
 *
 * 交互全部是 CSS transform 动画 + DOM 粒子（不加皮肤素材）：
 * 抚摸挤压、连点晕头彩蛋、拖拽落地摇晃、空闲随机小动作；
 * Electron 模式宠物本体 no-drag，拖窗走 petShell.moveBy IPC；
 * 命中区域 = 宠物本体（周边透明区智能穿透，set-mouse-ignore IPC）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { petPageHTML, panelPageHTML } from '../dist/ui/pages.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('桌宠页：交互动画、粒子与台词包齐全（台词跟皮肤走）', () => {
  const html = petPageHTML()
  for (const kf of ['pet-squish', 'pet-wobble', 'pet-look', 'pet-stretch', 'pet-doze', 'pet-walk', 'pet-float']) {
    assert.ok(html.includes('@keyframes ' + kf), '缺少动画 ' + kf)
  }
  assert.ok(html.includes('pet-particle'), '粒子元素样式')
  for (const fn of ['function petReact', 'function landingReact', 'function sayLine', 'function spawnParticles', 'function playAnim', 'function skinLines', 'function roamStart', 'function stopRoam', 'function roamMoveTo']) {
    assert.ok(html.includes(fn), '缺少 ' + fn)
  }
  // 自由活动：闲时自己逛——整个屏幕随机跑，被打断立刻回原位（不回就会越飘越远）。
  assert.ok(html.includes('function roamEnabled'), '缺自由活动开关')
  assert.ok(html.includes('function goHome'), '缺回原位实现')
  assert.ok(html.includes('goHome(450)'), '打断时必须立刻回原位')
  assert.ok(html.includes('function roamPick'), '缺屏幕内随机取点')
  assert.ok(html.includes('ROAM_SPEED'), '走速必须可调（慢慢跑，不是瞬移）')
  assert.ok(html.includes('workArea'), '取点应基于屏幕工作区')
  // 右键菜单整体移除（用户 2026-10-21：「右击他会出选项，不要这个」）；
  // 原来只存在于菜单里的「自由活动」搬到面板设置页。
  assert.ok(!html.includes('MENU_ITEMS'), '右键菜单应已删除')
  assert.ok(!html.includes('contextmenu'), '不应再拦右键事件')
  assert.ok(!html.includes('id="menu"'), '菜单 DOM 应已删除')
  const panelForRoam = panelPageHTML()
  assert.ok(panelForRoam.includes('id="setRoam"'), '自由活动开关应在面板设置（伴侣组）')
  // 自由活动开关必须走后端 settings（真实报障：面板关了桌宠还跑——面板与悬浮窗
  // 在 Electron 里是不同存储分区，localStorage 互不可见）。localStorage 方案已废弃。
  assert.ok(!panelForRoam.includes("localStorage.setItem('pet.roam'"), '面板不得再写 localStorage（跨分区不可见）')
  assert.ok(!html.includes("localStorage.getItem('pet.roam')"), '悬浮页不得再读 localStorage')
  assert.ok(panelForRoam.includes('put({ roam:'), '面板应 PUT roam 到后端 settings')
  assert.ok(html.includes('snap.settings.roam'), '悬浮页应读后端下发的 settings.roam')
  assert.ok(html.includes('if (busyRoam || !roamEnabled()) return'), '调度器应避开进行中/已关闭')
  // 逛到一半被关掉也要立刻收手回原位，别把这一轮走完。
  assert.ok(html.includes('if (!roamEnabled()) { stopRoam(); return }'), '漫游循环内应复查开关')
  // 台词跟皮肤走：五套服装各挂一包（JK→学院、OL→总裁、女警/旗袍→御姐、
  // 中华娘→古风），未列皮肤（自制）退回 default；每类台词都有货。
  assert.ok(html.includes('const LINE_PACKS'), '缺少台词包')
  assert.ok(html.includes('const SKIN_LINES'), '缺少皮肤→台词包映射')
  for (const skin of ['whale', 'whale-ol', 'whale-police', 'whale-hanfu', 'whale-qipao']) {
    assert.ok(html.includes("'" + skin + "':"), 'SKIN_LINES 缺皮肤 ' + skin)
  }
  for (const pack of ['default', 'yujie', 'ceo', 'academy', 'gufeng']) {
    assert.ok(new RegExp(pack + ':\\s*\\{').test(html), 'LINE_PACKS 缺台词包 ' + pack)
  }
  for (const cat of ['idle:', 'work:', 'dizzy:', 'land:', 'doze:', 'rest:', 'roam:']) {
    const count = html.split(cat).length - 1
    assert.ok(count >= 5, '台词类别 ' + cat + ' 覆盖不全（' + count + '/5）')
  }
  assert.ok(!html.includes('loli'), '萝莉包（无服装可挂）应已删除')
  // 状态 HUD 关闭：台词必须让路（sayLine 里检查 hudVisible）
  assert.ok(html.includes('function hudVisible') && html.includes('if (!hudVisible()) return'), 'sayLine 必须在状态 HUD 关闭时静默')
  assert.ok(html.includes('待机中') && html.includes('没有运行中的任务'), '只留状态时待机也要保留常驻状态条')
  assert.ok(!html.includes('${'), '嵌入 JS 只能字符串拼接')
})

test('台词风格系统已退役：换装即换口吻，无独立切换入口', () => {
  const panel = panelPageHTML()
  assert.ok(!panel.includes('setPersona'), '面板不应再有台词风格下拉')
  assert.ok(!panel.includes('petPersona'), '面板不应再引用 petPersona')
  const pet = petPageHTML()
  assert.ok(!pet.includes('切换台词风格'), '右键菜单不应再有循环切换项')
  assert.ok(!pet.includes('petPersona'), '悬浮页不应再引用 petPersona')
  assert.ok(!pet.includes('PERSONA_ORDER'), '人格循环常量应已删除')
})

test('桌宠页：互动反应帧接线（点有反应、拖有脾气）', () => {
  const html = petPageHTML()
  for (const fn of ['function showReaction', 'function clearReaction', 'function loadSkinReactions']) {
    assert.ok(html.includes(fn), '缺少 ' + fn)
  }
  // 四个互动点都接了反应帧：抚摸 1.5s / 晕头 3s（撑满冷静期）/ 拖拽常驻 / 落地生气 2s
  assert.ok(html.includes("showReaction('pat', 1500)"), '抚摸未接 pat 帧')
  assert.ok(html.includes("showReaction('dizzy', 3000)"), '连点彩蛋未接 dizzy 帧')
  assert.ok(html.includes("showReaction('drag', 0)"), '拖拽未接 drag 帧（ms=0 常驻到落地）')
  assert.ok(html.includes("showReaction('angry', 2000)"), '拖拽落地未接 angry 帧')
  // 无反应帧的皮肤（自制皮肤）退回纯 CSS 动画：可用性判定必须存在
  assert.ok(html.includes('reactions.indexOf(name) < 0'), '缺反应帧可用性判定（向后兼容回退）')
  // 状态帧优先：applySkin 切状态时必须顶掉反应帧并清计时
  assert.ok(html.includes('if (reactionTimer) { clearTimeout(reactionTimer); reactionTimer = null }'), 'applySkin 应撤销在途反应帧')
})

test('桌宠页：皮肤帧加载策略（会话级稳定 URL + 预加载，不得逐次重载）', () => {
  const html = petPageHTML()
  // 真实开销：旧写法每次状态切换拼 ?t=Date.now()，叠加服务端 no-cache →
  // 每帧强制重新下载+解码（单帧可达 150KB，一个任务 5~6 次切换）。
  assert.ok(!html.includes("?t=' + Date.now()"), '状态帧不得再用逐次变化的 cache-buster')
  assert.ok(!html.includes('?t='), '不应残留任何逐次变化的帧 URL 版本戳')
  assert.ok(html.includes('ASSET_V = String(Date.now())'), '版本戳应是页面会话级常量')
  assert.ok(html.includes('function frameURL'), '帧 URL 应统一走构造函数（与预加载逐字一致）')
  // 预加载：帧是有限集，切皮肤时一次拉完常驻内存；Image 引用要被持有防 GC。
  assert.ok(html.includes('function preloadSkin'), '缺预加载实现')
  assert.ok(html.includes('preloadedSkins'), '每套皮肤只应预加载一次')
  assert.ok(html.includes('frameHolders.push'), '必须持有 Image 引用（防 GC 后又重新解码）')
  assert.ok(html.includes('new Image()'), '预加载应走 Image 预热')
  assert.ok(html.includes('skinStates'), '预加载清单要含状态帧（不只反应帧）')
  // 竞态：首帧 render 常早于 /api/skins 响应，清单未到时不得标记已预加载，
  // 否则清单到了会因标记而永远跳过（等于预加载失效）。
  assert.ok(html.includes('if (!skinStates[skin]) return'), '清单未就绪时必须跳过且不标记')
  // 切帧路径必须复用同一构造函数，否则预加载的 URL 对不上、缓存白做。
  assert.ok(html.includes("frameURL(skin, state, '.svg')"), 'applySkin 应走 frameURL')
  assert.ok(html.includes("frameURL(snap.settings.skin, name, '.png')"), 'showReaction 应走 frameURL')
})

test('桌宠页：可见性门控（隐藏不空转，SSE 与通知不受影响）', () => {
  const html = petPageHTML()
  assert.ok(html.includes('function petHidden'), '缺可见性判定')
  assert.ok(html.includes("document.visibilityState === 'hidden'"), '应基于 visibilityState 判定')
  assert.ok(html.includes("addEventListener('visibilitychange'"), '缺可见性变化监听')
  // 四处轮询/调度都必须门控（tick、loadToday、空闲小动作、漫游调度）。
  assert.ok(html.includes('if (!snap || petHidden()) return'), 'tick 应门控')
  assert.ok(html.includes('if (!petHidden()) loadToday()'), '今日统计轮询应门控')
  assert.ok(html.includes('activeTasks().length || petHidden()'), '空闲小动作应门控')
  assert.ok(html.includes('!roamEnabled() || petHidden()'), '漫游调度应门控')
  // 恢复可见必须重置久坐计时：隐藏期间停摆，restBaseTs 陈旧会立刻误报「坐了很久」。
  const at = html.indexOf("addEventListener('visibilitychange'")
  const body = html.slice(at, at + 900)
  assert.ok(body.includes('restBaseTs = Date.now()'), '恢复可见应重置久坐计时（防误报）')
  assert.ok(body.includes('lastNudge = Date.now()'), '漫游计时也应重新开始（别一露头就跑）')
  // 隐藏时必须收手漫游：busyRoam 不清，async 循环睡醒后会继续把窗口挪出去。
  assert.ok(body.includes('stopRoam()'), '隐藏应停掉进行中的漫游')
  // SSE 不能被门控：窗口藏着也要收到任务完成通知与告警。
  assert.ok(!/new EventSource[^]*?petHidden/.test(html.slice(html.indexOf('const es = new EventSource'), html.indexOf('const es = new EventSource') + 400)), 'SSE 不应被可见性门控')
})

test('桌宠页：久坐提醒（健康提醒）接线', () => {
  const html = petPageHTML()
  for (const marker of ['function restCheck', 'function restRemind', 'restBaseTs']) {
    assert.ok(html.includes(marker), '缺少 ' + marker)
  }
  // 墙钟计时：不看任务在不在跑（读代码时 DSH 空闲也要算坐着）
  assert.ok(!/if \(snap\.task\) \{[^}]*rest/.test(html), '计时不应依赖任务运行')
  // 真实系统空闲：Electron IPC + 离开 ≥3 分钟归零
  assert.ok(html.includes('systemIdle'), '未接系统空闲 IPC')
  assert.ok(html.includes('restIdleSec >= IDLE_RESET_SEC'), '离开 3 分钟应归零')
  // 两个出口：起来走走 / 稍后 10 分钟；按钮浮在气泡里需收回鼠标交互
  assert.ok(html.includes('id="restWalk"'), '缺「起来走走」按钮')
  assert.ok(html.includes('id="restLater"'), '缺「稍后」按钮')
  assert.ok(html.includes("el.closest('#restActions')"), '气泡按钮需要收回鼠标交互')
  assert.ok(html.includes('restPromptUntil'), '缺提醒提示态')
  assert.ok(html.includes("skinLines('rest')"), '到点应说 rest 台词')
  const panel = panelPageHTML()
  assert.ok(panel.includes('id="setRestMinutes"'), '面板缺提醒间隔输入')
  assert.ok(panel.includes('id="setRestEnabled"'), '面板缺启用开关')
  assert.ok(panel.includes('久坐提醒'), '面板卡片文案')
  assert.ok(panel.includes('put({ restReminder:'), '面板改动应即时 PUT')
  // 右键菜单已删除：面板文案里不能再出现「右键菜单」这种指向已删入口的说明，
  // 久坐重置口径写成「起来走走 / 离开电脑自动重算」。
  assert.ok(!panel.includes('右键菜单'), '面板文案不应再提右键菜单')
  assert.ok(panel.includes('起来走走或离开电脑会自动重算'), '久坐提醒说明应写清自动重算口径')
  // 壳侧：系统空闲走 powerMonitor（GetLastInputInfo 语义）
  const main = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8')
  const preload = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8')
  assert.ok(main.includes('powerMonitor.getSystemIdleTime'), '主进程需暴露系统空闲')
  assert.ok(main.includes("'pet-shell:idle'"), '主进程缺 idle IPC')
  assert.ok(preload.includes('systemIdle'), 'preload 缺 systemIdle 桥')
})

test('桌宠页：Electron 模式宠物 no-drag + 主进程跟手拖窗', () => {
  const html = petPageHTML()
  assert.ok(html.includes('body.electron #pet'), '宠物本体需 no-drag 才能收点击')
  assert.ok(html.includes('-webkit-app-region: no-drag'), 'no-drag 声明')
  // 位移全权交给主进程：页面只发 dragStart/dragEnd，不再用 screenX 算位移
  // （175% 缩放等非整数 DPR 下渲染进程坐标会放大位移 → 长按宠物自己跑走）。
  assert.ok(html.includes('window.petShell.dragStart'), '越过阈值应通知主进程开始跟手')
  assert.ok(html.includes('window.petShell.dragEnd'), '松手/丢捕获应通知主进程停止跟手')
  assert.ok(html.includes('if (pd.moved) return'), '开拖后页面不再插手位移')
  assert.ok(html.includes('DRAG_PX'), '拖拽阈值应集中成一个常量')
  // 防滑走兜底：按键已松开 / 丢失指针捕获都要收尾，别留着残缺的拖拽状态
  assert.ok(html.includes('e.buttons === 0'), '按键松开必须收尾')
  assert.ok(html.includes('lostpointercapture'), '丢失指针捕获也要收尾')
  // 点击与长按都触发抚摸，拖拽落地摇晃
  assert.ok(html.includes('petReact()'), '点击触发抚摸')
  assert.ok(html.includes('landingReact()'), '拖拽落地触发摇晃')
})

test('Electron 壳：拖拽跟手 IPC 面完整', async () => {
  const preload = await readFile(join(ROOT, 'electron', 'preload.cjs'), 'utf8')
  const main = await readFile(join(ROOT, 'electron', 'main.cjs'), 'utf8')
  assert.ok(preload.includes("ipcRenderer.send('pet-shell:drag-start'"), 'preload 暴露 dragStart')
  assert.ok(preload.includes("ipcRenderer.send('pet-shell:drag-end'"), 'preload 暴露 dragEnd')
  assert.ok(main.includes("ipcMain.on('pet-shell:drag-start'"), 'main 处理 drag-start')
  assert.ok(main.includes("ipcMain.on('pet-shell:drag-end'"), 'main 处理 drag-end')
  // 跟手真值 = 系统光标（不是渲染进程 screenX），且必须过屏幕夹子
  assert.ok(main.includes('screen.getCursorScreenPoint()'), '跟手必须读系统光标')
  const dragBody = main.slice(main.indexOf("ipcMain.on('pet-shell:drag-start'")).slice(0, 900)
  assert.ok(dragBody.includes('clampBounds'), '跟手挪窗必须夹回屏幕')
  assert.ok(dragBody.includes('safeSetPosition'), '跟手挪窗必须走 safeSetPosition（非法坐标不许喂原生层）')
  // 壳自我重启：壳文件（main/preload）比进程新就 relaunch 一次，
  // 否则 DSH 快速重启时壳存活，会继续跑旧 preload（「改了没用」的经典陷阱）。
  assert.ok(main.includes('function relaunchIfStale'), '缺壳自我重启')
  assert.ok(main.includes('app.relaunch()'), '壳过期应 relaunch')
  assert.ok(main.includes('relaunchIfStale()'), '看门狗应检查壳是否过期')
  // 自由活动：主进程做平滑补间并夹进目标屏幕工作区，且位置写盘要节流
  assert.ok(preload.includes("ipcRenderer.send('pet-shell:roam-to'"), 'preload 暴露 roamTo')
  assert.ok(preload.includes("ipcRenderer.send('pet-shell:roam-stop'"), 'preload 暴露 roamStop')
  assert.ok(preload.includes("ipcRenderer.invoke('pet-shell:work-area'"), 'preload 暴露 workArea')
  assert.ok(main.includes("ipcMain.handle('pet-shell:work-area'"), 'main 提供屏幕工作区')
  const roamBody = main.slice(main.indexOf("ipcMain.on('pet-shell:roam-to'")).slice(0, 2500)
  assert.ok(roamBody.includes('getDisplayNearestPoint'), '自由活动应夹进目标屏幕工作区')
  assert.ok(roamBody.includes('safeSetPosition'), '自由活动补间必须走 safeSetPosition')
  assert.ok(main.includes("ipcMain.on('pet-shell:roam-stop'"), 'main 处理 roam-stop')
  assert.ok(main.includes('function scheduleSaveBounds'), '位置写盘必须节流（补间每秒几十次 moved）')
  // 主进程异常兜底（真实事故：自由活动时 setPosition 收到非法坐标，补间里每 16ms 抛一次
  // → Electron 每抛一次弹一个「A JavaScript error occurred in the main process」模态框，
  // 用户看到的就是「偶尔多次弹窗」）。坐标必须校验，异常只记日志不弹框。
  assert.ok(main.includes("process.on('uncaughtException'"), '主进程需兜底未捕获异常（不弹模态框）')
  assert.ok(main.includes('function safeSetPosition'), '缺安全的 setPosition 包装')
  assert.ok(main.includes('function safeSetBounds'), '缺安全的 setBounds 包装')
  assert.ok(main.includes('Number.isFinite(nx)'), 'setPosition 包装必须校验坐标')
  assert.ok(!/win\.setPosition\(/.test(main), '不应再有裸 win.setPosition 调用')
  assert.ok(!/win\.setBounds\(/.test(main), '不应再有裸 win.setBounds 调用')
  // 旧 IPC 保留兼容
  assert.ok(preload.includes("ipcRenderer.send('pet-shell:move-by'"), 'preload 仍暴露 moveBy')
  assert.ok(main.includes("ipcMain.on('pet-shell:move-by'"), 'main 仍处理挪窗')
  assert.ok(main.includes('safeSetPosition(win, c.x, c.y)'), '旧 moveBy 挪窗也要走包装')
  assert.ok(main.includes("ipcMain.handle('pet-shell:bounds'"), 'main 提供窗口位置')
  // 屏幕夹子：启动恢复/显示/moveBy 三条路径都必须过 clampBounds
  // （真实事故：窗口被拖到 y=-561 屏幕外，重启后桌宠"失踪"）。
  assert.ok(main.includes('function clampBounds'), '缺屏幕夹子 clampBounds')
  assert.ok(main.includes('clampBounds({ ...defaultBounds(), ...loadBounds() })'), '启动恢复必须夹回屏幕')
  assert.ok(main.includes('伴侣回到屏幕'), '托盘缺救援菜单项')
  const moveByBody = main.slice(main.indexOf("ipcMain.on('pet-shell:move-by'"))
  assert.ok(moveByBody.includes('clampBounds'), 'moveBy 挪窗必须夹回屏幕')
  // 系统通知：所有任务都通知；成功 5 秒内合并，失败立即（不再有固定时长门槛）
  assert.ok(preload.includes("ipcRenderer.send('pet-shell:notify'"), 'preload 暴露 notify')
  assert.ok(main.includes("ipcMain.on('pet-shell:notify'"), 'main 处理 notify')
  assert.ok(main.includes('new Notification('), 'main 应投递系统通知')
  assert.ok(main.includes('setAppUserModelId'), 'Windows 需 AppUserModelId 才显示 toast')
  assert.ok(main.includes("app.setName('DSH 伴侣')"), '通知标题栏不能沿用 Electron 应用名')
  assert.ok(main.includes('AppUserModelId') && main.includes('DisplayName'), 'AUMID 应注册显示名/图标')
  assert.ok(main.includes('writeShortcutLink') && main.includes('appUserModelId'), 'Windows toast 应用名应通过开始菜单快捷方式注册')
  assert.ok(main.includes('com.qiuzhiyei.dsh-companion'), '通知应用标识应稳定')
  const page = petPageHTML()
  assert.ok(page.includes('function canNotify'), '缺通知开关判定')
  assert.ok(page.includes('snap.settings.notify !== false'), '通知应受 settings.notify 门控')
  assert.ok(page.includes('notifyFinished') && page.includes('notifyAlert'), '完成/预算两类通知')
  assert.ok(page.includes("'任务完成'") && page.includes("'任务中断'") && page.includes("'任务失败'"), '通知标题应为干净的状态词')
  assert.ok(page.includes("'任务已结束'") && page.includes('privateMode()'), '隐私模式下通知不应泄露项目/金额')
  assert.ok(page.includes('dur < 60000') === false, '不得再用固定 60 秒门槛过滤通知')
  assert.ok(page.includes('notifySuccessQueue') && page.includes('NOTIFY_BATCH_MS'), '成功任务应短时间合并，避免短任务刷屏')
  assert.ok(page.includes('r.status !== \'success\''), '失败/中断应立即通知，不参与合并')
  assert.ok(page.includes('id="petFallback"') && page.includes('is-broken'), '图片加载失败应有占位，不能露出 broken-image 方框')
  assert.ok(page.includes('petImageReady') && page.includes('markPetBroken'), '未解码图片不能作为点击命中区域')
  assert.ok(page.includes('pet-shadow') && page.includes('petTilt'), '桌宠应有地面阴影与轻量 3D 跟手')
  // 页面脚本必须整体可解析：通知正文里的 \n 曾在模板字符串里变成真实换行，
  // 导致整页 JS SyntaxError、宠物 img 完全不加载（2026-11-04 真实事故）。
  for (const match of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    assert.doesNotThrow(() => new Function(match[1]), '桌宠页内联脚本必须能通过 JS 语法解析')
  }
  assert.ok(page.includes('msg.alert.time !== prevAlertTime'), '预算告警只在新增时通知')
  // 余额低告警：通知标题区分 + 举牌警示态（低于阈值金额转红、副标题提示充值）
  assert.ok(page.includes('余额不足'), '告警通知标题应区分余额不足与预算告警')
  assert.ok(page.includes("setState('warn'"), '举牌应有余额不足警示态')
  assert.ok(page.includes('#placard[data-state="warn"]'), '警示态应有样式（金额转红）')
  assert.ok(page.includes('balance.lowBalance'), '举牌判警应读设置阈值')
})

test('托盘菜单必须状态感知（用户：二合一标签点了不知道现在什么状态）', async () => {
  const main = await readFile(join(ROOT, 'electron', 'main.cjs'), 'utf8')
  // 旧标签是「显示 / 隐藏伴侣」「暂停 / 恢复统计」——看不出当前态，也看不出有没有按上。
  assert.ok(!main.includes('显示 / 隐藏伴侣'), '不得再用二合一标签（显示/隐藏）')
  assert.ok(!main.includes('暂停 / 恢复统计'), '不得再用二合一标签（暂停/恢复）')
  // 统计开关用 checkbox：勾选 = 正在统计；关闭伴侣是动作项，不再是 checkbox。
  assert.ok((main.match(/type: 'checkbox'/g) || []).length >= 1, '统计项应是 checkbox')
  assert.ok(main.includes("tray.on('click', () => openPanel())"), '托盘左键应打开面板，不能隐藏到托盘')
  // 状态来源：窗口 isVisible + 插件 /api/state 的 settings.paused（看门狗轮询缓存）。
  assert.ok(main.includes('win.isVisible()'), '显隐勾选态必须读窗口真实可见性')
  assert.ok(main.includes('readPetState'), '暂停勾选态必须读插件真实状态')
  assert.ok(main.includes('lastPetState = state'), '看门狗轮询应缓存 state 供菜单读')
  // 状态变化要能刷新菜单：窗口显隐事件 + 看门狗轮询后都要 sync。
  assert.ok(main.includes("win.on('show', scheduleTraySync)"), '窗口显示后应刷新菜单')
  assert.ok(main.includes("win.on('hide', scheduleTraySync)"), '窗口隐藏后应刷新菜单')
  // 轮询拿到 state 后必须触发菜单刷新（按代码顺序判定，不依赖注释文本）。
  const atState = main.indexOf('lastPetState = state')
  const atSettings = main.indexOf('const s = state', atState)
  assert.ok(atState > 0 && atSettings > atState, '看门狗应解析 state.settings')
  assert.ok(
    main.slice(atState, atSettings).includes('scheduleTraySync()'),
    '缓存 state 后应触发菜单刷新（paused 可能在面板里被改过）',
  )
  // 悬停 tooltip 也要带状态（不点开菜单就能看）。
  assert.ok(main.includes('setToolTip(`DSH 伴侣'), 'tooltip 应带当前显隐/暂停状态')
  // 标签保持中性，当前统计态靠 checkbox 勾选表达。
  assert.ok(main.includes("label: '统计'"), '统计项标签应为中性的「统计」')
  assert.ok(main.includes("label: '关闭伴侣'"), '关闭伴侣应作为动作项')
  assert.ok(main.includes('void setPetVisible(false)') && main.includes('petPutSettings({ showPet: visible })'), '托盘关闭必须写回 settings.showPet')
  assert.ok(main.includes('show: false') && main.includes('settings.showPet === false'), '启动时应先读取设置，关闭状态不要先弹窗')
  assert.ok(!main.includes('当前已暂停'), '不得再用自解释长文案（用户嫌难懂）')
  // 勾选语义：统计项勾上 = 正在统计（= !paused），与显隐项同逻辑。
  assert.ok(main.includes('menuPause.checked = !paused'), '统计勾选态应 = 非暂停')
  // /api/pause 是 toggle 端点：意图与当前态不同才发请求，避免误切。
  assert.ok(main.includes('wantRunning !== running'), 'toggle 端点须按意图与当前态差异决定是否发请求')
})

test('命中区域 = 宠物本体：周边透明区不再可拖/可点（智能穿透）', async () => {
  const html = petPageHTML()
  // Electron 舞台不再是原生拖拽区（旧版整窗 drag——周边透明区也能拖走窗口，
  // 用户明确吐槽范围太广）。把 no-drag 先剔掉再断言，避免子串误判。
  assert.ok(!html.replace(/no-drag/g, '').includes('-webkit-app-region: drag'), '舞台必须不再是原生拖拽区')
  // 智能穿透：elementFromPoint 命中判定 + setMouseIgnore IPC
  assert.ok(html.includes('document.elementFromPoint'), '缺悬停命中判定')
  assert.ok(html.includes('setMouseIgnore'), '页面缺 setMouseIgnore 调用')
  // 右键菜单已整体移除（用户要求），页面不再拦右键事件
  assert.ok(!html.includes('addEventListener(\'contextmenu\''), '不应再监听右键')
  // 两种模式的拖拽都绑在宠物本体上（不再有 stage.addEventListener('pointerdown')）
  assert.ok(!html.includes("stage.addEventListener('pointerdown'"), '浏览器模式拖拽必须绑宠物本体')
  assert.ok(html.includes("petEl.addEventListener('pointerdown'"), '拖拽必须绑宠物本体')
  assert.ok(html.includes("bindWindowDrag($('bubble')") && html.includes('const onStatus = !avatarVisible()'), '只留状态时气泡自身必须可拖动')
  // 气泡纯展示，不吃鼠标
  assert.ok(/#bubble \{[^}]*pointer-events: none/.test(html), '气泡应 pointer-events:none')
  // 壳侧 IPC 面
  const preload = await readFile(join(ROOT, 'electron', 'preload.cjs'), 'utf8')
  const main = await readFile(join(ROOT, 'electron', 'main.cjs'), 'utf8')
  assert.ok(preload.includes("ipcRenderer.send('pet-shell:set-mouse-ignore'"), 'preload 暴露 setMouseIgnore')
  assert.ok(main.includes("ipcMain.on('pet-shell:set-mouse-ignore'"), 'main 处理智能穿透')
  assert.ok(main.includes('if (clickThrough) return'), '全穿透模式必须拒绝页面收回交互')
  assert.ok(main.includes('setIgnoreMouseEvents(true, { forward: true })'), '窗口常态必须是穿透基线')
})

test('悬浮页：滚轮缩放必须按住 Ctrl（点击穿透下滚轮会转发进来，裸滚轮=误触）', () => {
  const page = petPageHTML()
  const at = page.indexOf("addEventListener('wheel'")
  assert.ok(at > 0, '缺 wheel 监听')
  const body = page.slice(at, at + 700)
  assert.ok(body.includes('e.ctrlKey'), '滚轮缩放必须要求 ctrlKey')
  assert.ok(body.includes('e.preventDefault()'), '命中时 preventDefault，否则浏览器模式会连带缩放整页')
  assert.ok(body.includes('passive: false'), 'preventDefault 要求非 passive 监听')
  // 护栏：先判断修饰键再改 scale，别让裸滚轮走到 setScale 分支
  const ctrlAt = body.indexOf('e.ctrlKey')
  const nextAt = body.indexOf('snap.settings.scale +')
  assert.ok(ctrlAt > 0 && nextAt > ctrlAt, '修饰键判断必须在改 scale 之前')
})

test('悬浮页：深海终端 HUD（气泡变体 / 状态映射 / 余额举牌）', () => {
  const html = petPageHTML()
  // 气泡结构：图标 + 标题 + 单行 meta + 操作区（最多两行）
  for (const id of ['bubble', 'bubbleMark', 'bubbleTitle', 'bubbleMeta', 'bubbleActions', 'bubbleDismiss', 'restActions']) {
    assert.ok(html.includes('id="' + id + '"'), '缺气泡锚点 ' + id)
  }
  assert.ok(html.includes('-webkit-line-clamp: 2'), '气泡 meta 最多两行（设计稿）')
  assert.ok(html.includes('min(320px'), '气泡最宽 320（设计稿）')
  assert.ok(/#bubble \{[^}]*pointer-events: none/.test(html), '气泡纯展示，不吃鼠标（按钮单独收回交互）')
  // 状态映射：开始 2s / 运行中常驻状态 / 完成 5s / 失败常驻 / 待机收起
  assert.ok(html.includes('startUntil = Date.now() + 2000'), '任务启动气泡停留 2 秒')
  assert.ok(html.includes("setBubble('info', 'running'"), '运行中应常驻状态气泡（用户反馈补回）')
  assert.ok(html.includes('snap.label ||'), '运行气泡标题用宿主状态文案')
  assert.ok(html.includes('fmtClock(Date.now() - task.startTime)'), '运行气泡显示实时计时')
  assert.ok(html.includes('fmtTokens(task.tokens.totalTokens)'), '运行气泡显示实时 Token')
  assert.ok(html.includes('if (activeTasks().length) renderHud()'), 'tick 每秒刷新运行状态')
  assert.ok(html.includes('function activeTasks') && html.includes('renderTaskStack'), '并行任务应使用任务列表而不是固定单任务')
  assert.ok(html.includes('all.length === 0') && html.includes('1 个或多个'), '只剩一个任务时也应保留阶段行')
  assert.ok(html.includes('还有 ') && html.includes('ts-row'), '多任务列表应有截断/更多提示')
  // 任务条宽度跟文字走：固定 320 时短任务名和状态之间会空出一大截（用户反馈）。
  assert.ok(/#taskStack \{[^}]*width: max-content/.test(html), '任务条宽度应按内容自适应')
  assert.ok(/#taskStack \{[^}]*max-width: min\(320px/.test(html), '任务条仍要有 320 上限，长名字用省略号')
  assert.ok(html.includes('taskPhaseLabel') && html.includes("'等待模型'") && html.includes("'执行工具'"), '并行任务应显示各自阶段')
  assert.ok(html.includes('data-phase="waiting"') && html.includes('data-phase="tool"') && html.includes('rgba(122,162,255'), '阶段应有独立颜色（等待/输出/工具）')
  assert.ok(html.includes('flashUntil = Date.now() + 5000'), '完成气泡停留 5 秒')
  assert.ok(html.includes('flashPersist = true'), '失败气泡应常驻到点掉（不自动消失）')
  assert.ok(html.includes('setBubble(null)'), '待机/纯宠物模式要收起气泡')
  assert.ok(html.includes('width: max-content') && html.includes('max-width: min(320px'), '气泡宽度应随内容自适应而不是固定 320')
  assert.ok(html.includes("ok ? 'ok' :"), '完成用 ok 变体')
  // 隐私模式只留状态词
  assert.ok(html.includes('function privateMode'), '缺隐私模式判定')
  assert.ok(html.includes("if (privateMode())") && html.includes('隐私模式：余额已隐藏'), '隐私模式双击不得查询/显示余额')
  assert.ok(html.includes("'任务开始'") && html.includes("'已完成'"), '隐私模式应退化为状态词')
  // 余额举牌：设计稿标签/金额/币种/副标题 + 今日消耗
  for (const cls of ['p-label', 'p-amount', 'p-amt', 'p-cur', 'p-sub']) {
    assert.ok(html.includes(cls), '缺举牌样式 ' + cls)
  }
  assert.ok(html.includes('/api/balance/summary?period=today'), '举牌副标题应读今日消耗')
  assert.ok(html.includes('bg 210px') || html.includes('width: 210px'), '举牌宽度按设计稿 210')
  assert.ok(html.includes('#placard[data-state="warn"]'), '余额低于阈值应有警示态')
  // 呼吸动画：待机 3.2s、任务中 1.4s；减少动态效果时关掉
  assert.ok(html.includes('@keyframes pet-breathe'), '缺待机呼吸')
  assert.ok(html.includes("pet.classList.toggle('is-working'"), '任务中应加快呼吸')
  assert.ok(html.includes('#pet.is-working img { animation-duration: 1.4s; }'), '任务中呼吸 1.4s')
  assert.ok(html.includes('prefers-reduced-motion'), '应尊重系统减少动态效果')
  // 浏览器/iframe 模式气泡回到文档流（否则绝对定位气泡会挂到视口外）
  assert.ok(html.includes('body.browser #stage #bubble'), '浏览器模式气泡应在文档流里')
  assert.ok(html.includes('position: relative; top: auto; left: auto; transform: none'), '浏览器模式气泡定位重置')
  // 余额举牌避让头部：打开时舞台整体下移、气泡暂时收起；关闭后恢复 HUD
  assert.ok(html.includes('body.electron.board-open #stage { padding-top: 100px; }'), '举牌打开时应下移舞台')
  assert.ok(html.includes('let boardOpen = false'), '缺 boardOpen 状态')
  assert.ok(html.includes("document.body.classList.add('board-open')"), '举牌时应加 board-open')
  assert.ok(html.includes("document.body.classList.remove('board-open')"), '收牌时应移除 board-open')
  assert.ok(html.includes('if (boardOpen) { setBubble(null); return }'), '举牌期间应收起气泡')
})

test('悬浮页：显示伴侣即时生效（SSE → IPC，不等 5s 看门狗）', async () => {
  const html = petPageHTML()
  assert.ok(html.includes('function syncShowPet'), '缺即时同步函数')
  assert.ok(html.includes('window.petShell.setVisible'), '页面应调用 setVisible IPC')
  assert.ok(html.includes('syncShowPet()'), 'render 应触发同步')
  assert.ok(html.includes('lastShowPet'), '应记住上次下发值，避免重复 IPC')
  const preload = await readFile(join(ROOT, 'electron', 'preload.cjs'), 'utf8')
  const main = await readFile(join(ROOT, 'electron', 'main.cjs'), 'utf8')
  assert.ok(preload.includes("ipcRenderer.send('pet-shell:set-visible'"), 'preload 暴露 setVisible')
  assert.ok(main.includes("ipcMain.on('pet-shell:set-visible'"), 'main 处理 set-visible')
  const body = main.slice(main.indexOf("ipcMain.on('pet-shell:set-visible'"))
  assert.ok(body.slice(0, 700).includes('win.show()'), '显示应立刻 show')
  assert.ok(body.slice(0, 700).includes('win.hide()'), '隐藏应立刻 hide')
  assert.ok(body.slice(0, 700).includes('clampBounds'), '显示前应夹回屏幕')
})