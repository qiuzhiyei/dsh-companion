/**
 * dsh-companion — DSH 伴侣插件入口。
 *
 * 核心定位：DSH 工作状态监测伴侣 —— 表现 DSH 任务的
 * 开始 / 等待 / 输出 / 收尾 / 成功 / 失败 / 中断，并统计时长、Token、
 * 费用与工具调用。默认皮肤是 whale（Q版鲸鱼娘，DeepSeek 品牌形象拟人化），
 * 5 套服装（JK/OL/女警/中华娘/旗袍）随下拉切换，皮肤即人格——画面、表情帧、
 * 台词口吻整套随服装走（早期的 fisherman 钓鱼佬与 monitor 状态监测员
 * 均已按用户要求移除）。
 *
 * 事件接入：真实通道（session/event、agent/status、agent/assistant-stream，
 * 见 src/adapter/dsh-adapter.ts）+ mock 事件模拟器（独立运行/测试）。
 * UI：内嵌 HTTP+SSE（伴侣页 /panel 面板）+ 可选 Electron 壳（真托盘、
 * 透明置顶悬浮窗）。存储：node:sqlite 优先，JSON 降级。
 *
 * 工程约定（继承自脚手架，见 README）：
 * - 相对导入带 .js 后缀；@deepseek-ai/dsh-* 仅 import type；
 * - schemastery 从 dependencies 解析（profile node_modules）；
 * - 自有资源（server/adapter/托盘）包进 ctx.effect，卸载可逆；
 * - 自定义事件只在 src/types.ts 声明合并过的通道上 emit。
 */
import Schema from '@deepseek-ai/schemastery';
import { PetEventBus } from './adapter/types.js';
import { DshAdapter } from './adapter/dsh-adapter.js';
import { MockDshAdapter } from './adapter/mock-adapter.js';
import { PetStateMachine } from './state-machine/pet-state-machine.js';
import { TaskTracker, finishedViewFromSession } from './state-machine/task-tracker.js';
import { BudgetGuard } from './state-machine/budget.js';
import { computePeriodStats, computeRanking, computeSeries } from './storage/stats.js';
import { exportSessions } from './storage/export.js';
import { openPetStore, clampBalanceMinutes, clampRetentionMonths, clampUiScale, retentionCutoff } from './storage/store.js';
import { AlertLog } from './storage/alert-log.js';
import { AccountBalanceSource } from './balance/source.js';
import { balancePeriodRange, collectBalanceSeries, summarizeBalance } from './balance/ledger.js';
import { OfficialPricingSource } from './pricing/official.js';
import { getHolidayCalendarView, getHolidayDates, loadHolidayCalendar, syncHolidayCalendar, } from './pricing/holidays.js';
import { SkinRegistry } from './ui/skins.js';
import { PetServer } from './ui/server.js';
import { TrayController } from './ui/tray.js';
import { SessionDeleter } from './ui-enhance/session-manager.js';
import { searchHistory, resolveHistoryTurn } from './ui-enhance/history-search.js';
import { DEFAULT_MODEL_PRICES, DEFAULT_SETTINGS, DEFAULT_USD_CNY_RATE, EVENTS, LEGACY_DEFAULT_MODEL_PRICES, } from './types.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
// ---------------------------------------------------------------------------
// Config（schemastery；无效配置在加载期响亮失败 —— ValidationError）
// ---------------------------------------------------------------------------
export const Config = Schema.object({
    adapter: Schema.union(['auto', 'mock'])
        .default('auto')
        .description("事件来源：'auto' 接 DSH 真实事件，'mock' 用内置事件模拟器独立演示"),
    dataDir: Schema.string()
        .default('')
        .description('数据目录（SQLite/JSON/设置）。空 = $DSH_HOME/dsh-companion，无 DSH_HOME 时 ~/.dsh/dsh-companion'),
    storage: Schema.union(['auto', 'sqlite', 'json'])
        .default('auto')
        .description("存储后端：'auto' 首选 node:sqlite、失败降级 JSON；'sqlite' 强制（不可用则报错）；'json' 强制"),
    currency: Schema.union(['CNY', 'USD']).default('CNY').description('费用计价货币'),
    usdCnyRate: Schema.number()
        .default(DEFAULT_USD_CNY_RATE)
        .description('官方价格 USD→CNY 折算率（currency=CNY 时生效；DeepSeek 官方定价以美元计）'),
    settleMs: Schema.natural()
        .default(8_000)
        .description('任务终态（完成/出错/中断）画面停留毫秒数，超时回到 idle'),
    logEvents: Schema.boolean().default(false).description('调试：打印收到的宿主事件'),
    server: Schema.object({
        enabled: Schema.boolean().default(true).description('是否启动伴侣/面板 HTTP 服务'),
        host: Schema.string().default('127.0.0.1').description('绑定地址（仅本机访问）'),
        port: Schema.natural().default(17_573).description('起始端口；被占时自动 +1 重试 10 次'),
        shell: Schema.union(['auto', 'off'])
            .default('auto')
            .description("'auto'：检测到 electron 时拉起伴侣壳（真托盘+透明悬浮窗）"),
        toast: Schema.boolean().default(true).description('预算告警尝试 Windows Toast 通知'),
    }).default({ enabled: true, host: '127.0.0.1', port: 17_573, shell: 'auto', toast: true }),
    mock: Schema.object({
        auto: Schema.boolean().default(false).description('mock 模式下周期性自动跑模拟任务'),
        intervalMs: Schema.natural().default(45_000).description('自动模拟任务间隔（毫秒）'),
        speed: Schema.number().default(1).description('模拟事件时间压缩倍数（演示用）'),
    }).default({ auto: false, intervalMs: 45_000, speed: 1 }),
});
// ---------------------------------------------------------------------------
// 插件入口
// ---------------------------------------------------------------------------
export const name = 'dsh-companion';
export const inject = [];
export function apply(ctx, config = Config({})) {
    const log = ctx.logger('dsh-companion');
    // 全部异步初始化与清理都收进一个 effect：可逆卸载是插件契约。
    ctx.effect(async () => {
        // ---- ① 数据目录与存储 ----
        const dataDir = config.dataDir || defaultDataDir();
        // 峰谷节假日日历：有本地缓存就加载，否则用内置 2025–2026。
        try {
            await loadHolidayCalendar(dataDir);
        }
        catch (error) {
            log.warn(`节假日日历加载失败（${String(error)}），继续使用内置日历`);
        }
        let store;
        let storageBackend = 'json';
        try {
            const opened = await openPetStore(dataDir, config.storage);
            store = opened.store;
            storageBackend = opened.backend;
            if (opened.degraded)
                log.warn('node:sqlite 不可用，已降级 JSON 存储');
        }
        catch (error) {
            log.warn(`存储初始化失败（${String(error)}），使用内存模式，重启后数据不保留`);
            const opened = await openPetStore(join(dataDir, 'fallback'), 'json');
            store = opened.store;
            storageBackend = 'in-memory-json';
        }
        // 告警记录：预算/余额告警与失败/中断任务都会落到这里，面板可回查。
        const alertLog = new AlertLog(join(dataDir, 'alerts.json'));
        await alertLog.load();
        // ---- ② 设置（存储值 ← Config 默认值合并） ----
        const settings = await store.loadSettings();
        settings.currency = settings.currency || config.currency;
        // 设置行 = 纯用户覆盖；内置/官方价在计算期合并（effectivePrices），
        // 避免旧默认值被持久化后永久压住自动抓取的新官方价。
        const stripped = stripLegacyDefaults(settings.modelPrices);
        if (Object.keys(stripped).length !== Object.keys(settings.modelPrices).length) {
            log.info('已清理退役的默认模型价格行（deepseek-chat/deepseek-reasoner）');
        }
        settings.modelPrices = stripped;
        // 一次性迁移 v2：fisherman 皮肤已整体移除，默认皮肤改为 whale（Q版鲸鱼娘）；
        // 旧默认 monitor 一并迁移，用户显式选择的其他皮肤不动。
        if (!settings.whaleMigrated) {
            if (settings.skin === 'fisherman' || settings.skin === 'monitor') {
                log.info('默认皮肤迁移：' + settings.skin + ' → whale（Q版鲸鱼娘；钓鱼佬已移除）');
                settings.skin = 'whale';
            }
            settings.whaleMigrated = true;
        }
        // 一次性迁移 v3：monitor（状态监测员）皮肤也已整体移除——曾显式选择它的
        // 用户搬回 whale。v1（fisherman→monitor）随两个皮肤先后退场已整体删除，
        // skinMigrated 字段一并移除（老库残值被 mergeSettings 静默忽略）。
        if (!settings.monitorRemoved) {
            if (settings.skin === 'monitor') {
                log.info('皮肤退役迁移：monitor → whale（状态监测员已移除）');
                settings.skin = 'whale';
            }
            settings.monitorRemoved = true;
        }
        // showPet 是总开关；autoStart 是旧的派生字段，启动时归一化。
        settings.autoStart = settings.showPet;
        await store.saveSettings(settings);
        let currentSettings = settings;
        // ---- ②b 余额台账（仅登录的 DeepSeek 账号；第三方渠道不查） ----
        // 凭证走宿主服务（ctx.get('credentials')，官方无 inject 读取通道）；
        // 账号 grant → platform 的 get_user_summary，失败静默降级，不影响启动。
        const balanceSource = new AccountBalanceSource({
            getCredentials: () => {
                const getter = ctx.get;
                if (typeof getter !== 'function')
                    return undefined;
                try {
                    return getter.call(ctx, 'credentials');
                }
                catch {
                    return undefined;
                }
            },
            logger: { warn: (message) => log.warn(message) },
        });
        const BALANCE_RETENTION_MS = 90 * 24 * 3600 * 1000;
        let balanceTimer = null;
        let balanceStartupTimer = null;
        /** 余额低告警武装标记：跌破报一次，回升到阈值以上重新武装。 */
        let lowBalanceArmed = true;
        async function sampleBalance(source, force = false) {
            if (!currentSettings.balance.enabled) {
                const last = await store.latestBalanceSnapshot().catch(() => null);
                return {
                    ok: true,
                    enabled: false,
                    signedIn: false,
                    at: last?.ts ?? null,
                    currency: last?.currency ?? currentSettings.currency,
                    normal: last?.normal ?? 0,
                    bonus: last?.bonus ?? 0,
                    totalCosts: last?.totalCosts ?? null,
                    error: null,
                    cached: false,
                };
            }
            const reading = await balanceSource.read(force);
            if (reading.ok) {
                try {
                    await store.saveBalanceSnapshot({
                        ts: reading.ts,
                        currency: reading.currency,
                        normal: reading.normal,
                        bonus: reading.bonus,
                        totalCosts: reading.totalCosts,
                        source,
                    });
                    await store.pruneBalanceSnapshots(Date.now() - BALANCE_RETENTION_MS);
                }
                catch (error) {
                    log.warn('余额快照落库失败:', error.message);
                }
                void checkLowBalance(reading);
            }
            return {
                ok: reading.ok,
                enabled: true,
                signedIn: reading.signedIn,
                at: reading.ts,
                currency: reading.currency,
                normal: reading.normal,
                bonus: reading.bonus,
                totalCosts: reading.totalCosts,
                error: reading.error,
                cached: reading.cached,
            };
        }
        async function balanceSummary(period) {
            const { from, to } = balancePeriodRange(period);
            const [points, baseline] = await Promise.all([
                store.listBalanceSnapshots(from, to).catch(() => []),
                store.latestBalanceSnapshot(from).catch(() => null),
            ]);
            return summarizeBalance({ period, snapshots: points, baseline });
        }
        /**
         * 余额趋势（面板余额卡的 30 天 sparkline）：按本地日取当天最后一个快照，
         * 避免一天多次采样把折线抖成锯齿。没有快照就返回空数组（页面显示引导）。
         */
        async function balanceSeries(days) {
            const spanDays = Math.max(1, Math.min(365, Math.round(Number(days)) || 1));
            const now = Date.now();
            const snapshots = await store
                .listBalanceSnapshots(now - spanDays * 86_400_000, now)
                .catch(() => []);
            return collectBalanceSeries(snapshots, spanDays, currentSettings.currency, now);
        }
        /**
         * 余额低告警：总可用（normal+bonus，与台账消耗口径一致）跌破阈值报一次；
         * 回升到阈值以上重新武装，再跌破会再报。告警走 BudgetAlert 同一呈现通道
         * （Toast + 桌宠气泡 + 面板横幅 + companion/budget-alert 事件）。
         */
        async function checkLowBalance(reading) {
            const threshold = currentSettings.balance.lowBalance;
            if (threshold === null || !(threshold > 0))
                return;
            const total = reading.normal + reading.bonus;
            if (total > threshold) {
                lowBalanceArmed = true;
                return;
            }
            if (!lowBalanceArmed)
                return;
            lowBalanceArmed = false;
            // void 调用：告警失败（含启动竞态——tray 在 effect 后段才创建，而启动
            // 采样 5s 就可能触发）不得产生 unhandled rejection 崩掉宿主。
            void (async () => {
                try {
                    await raiseAlert({
                        kind: 'balance-low',
                        taskKey: null,
                        limit: threshold,
                        actual: total,
                        message: `DeepSeek 余额不足：${total.toFixed(2)} ${reading.currency}（阈值 ${threshold} ${reading.currency}），请及时充值`,
                        time: Date.now(),
                    });
                }
                catch (error) {
                    log.warn('余额低告警发送失败:', error.message);
                }
            })();
        }
        function scheduleBalanceSampling() {
            if (balanceTimer !== null) {
                clearInterval(balanceTimer);
                balanceTimer = null;
            }
            if (balanceStartupTimer !== null) {
                clearTimeout(balanceStartupTimer);
                balanceStartupTimer = null;
            }
            if (!currentSettings.balance.enabled)
                return;
            // 启动后 5s 采一次，给当天一个起点；之后按设置间隔采样。
            balanceStartupTimer = setTimeout(() => { void sampleBalance('startup'); }, 5_000);
            balanceStartupTimer.unref?.();
            const intervalMs = currentSettings.balance.intervalMinutes * 60_000;
            balanceTimer = setInterval(() => { void sampleBalance('timer'); }, intervalMs);
            balanceTimer.unref?.();
        }
        scheduleBalanceSampling();
        // ---- ②c 数据保留（任务表清理）----
        // SQLite 任务表此前无任何清理（JSON 后端有 5000 条上限、余额快照有 90 天
        // prune），长期用会一直涨。策略：启动后延迟跑一次 + 每 24h 一次；
        // retention.months = null（默认）时完全不删，与历史行为一致。
        let retentionTimer = null;
        let retentionStartupTimer = null;
        async function retentionView() {
            const months = currentSettings.retention.months;
            const cutoff = retentionCutoff(months);
            const total = await store.countTasks().catch(() => 0);
            const candidates = cutoff === null ? 0 : await store.countTasksBefore(cutoff).catch(() => 0);
            return { months, cutoff, candidates, total };
        }
        async function pruneRetention() {
            const months = currentSettings.retention.months;
            const cutoff = retentionCutoff(months);
            if (cutoff === null) {
                return { removed: 0, total: await store.countTasks().catch(() => 0), months };
            }
            const removed = await store.pruneTasks(cutoff);
            // 删后重新计数（不用 total-removed 相减：countTasks 失败兜底为 0 时会算出负数）。
            const total = await store.countTasks().catch(() => 0);
            if (removed > 0) {
                log.info(`数据保留：清理 ${removed} 条早于 ${new Date(cutoff).toLocaleDateString('zh-CN')} 的任务，剩余 ${total} 条`);
            }
            return { removed, total, months };
        }
        /** 自动清理：非阻塞、失败只 warn（清理不是关键路径，不能影响启动）。 */
        async function autoPrune(reason) {
            if (currentSettings.retention.months === null)
                return;
            try {
                const result = await pruneRetention();
                if (result.removed > 0)
                    pushSnapshot();
            }
            catch (error) {
                log.warn(`自动清理（${reason}）失败:`, error.message);
            }
        }
        function scheduleRetentionPrune() {
            if (retentionTimer !== null) {
                clearInterval(retentionTimer);
                retentionTimer = null;
            }
            if (retentionStartupTimer !== null) {
                clearTimeout(retentionStartupTimer);
                retentionStartupTimer = null;
            }
            if (currentSettings.retention.months === null)
                return;
            // 启动后 30s 再跑：避开插件启动高峰（官方价抓取 3s、余额采样 5s）。
            retentionStartupTimer = setTimeout(() => { void autoPrune('startup'); }, 30_000);
            retentionStartupTimer.unref?.();
            retentionTimer = setInterval(() => { void autoPrune('timer'); }, 24 * 3600 * 1000);
            retentionTimer.unref?.();
        }
        scheduleRetentionPrune();
        // ---- ②a 官方价格源（DeepSeek 定价页自动同步 + 本地缓存）----
        const officialPricing = new OfficialPricingSource({
            dataDir,
            currency: () => currentSettings.currency,
            usdCnyRate: () => Number.isFinite(config.usdCnyRate) && config.usdCnyRate > 0
                ? config.usdCnyRate
                : DEFAULT_USD_CNY_RATE,
            logger: { info: (m) => log.info(m), warn: (m) => log.warn(m) },
            onChanged: () => {
                tracker.setPrices(effectivePrices());
                pushSnapshot();
            },
        });
        await officialPricing.init();
        /** 生效价格表：自定义行 > 官方抓取 > 内置兜底（都没有的模型按 0 计）。 */
        const effectivePrices = () => ({
            ...DEFAULT_MODEL_PRICES,
            ...officialPricing.table(),
            ...currentSettings.modelPrices,
        });
        // ---- ③ 事件总线 / 状态机 / 任务追踪 / 预算 ----
        const bus = new PetEventBus();
        const machine = new PetStateMachine({
            settleMs: config.settleMs,
            onStateChange: (from, to, cause) => {
                log.info(`state ${from} → ${to} (${cause})`);
                ctx.emit(EVENTS.stateChange, { from, to, snapshot: buildSnapshot() });
                pushSnapshot();
            },
        });
        let lastAlert = null;
        let alertClearTimer = null;
        const guard = new BudgetGuard(() => currentSettings.budget, () => effectivePrices());
        const tracker = new TaskTracker({
            modelPrices: effectivePrices(),
            onFinish: async (task) => {
                if (currentSettings.paused)
                    return;
                await persistTask(task);
                const today = await computePeriodStats(store, 'today');
                const dailyAlert = guard.checkDaily({
                    totalTokens: today.totalTokens,
                    cost: today.cost,
                });
                if (dailyAlert)
                    await raiseAlert(dailyAlert);
            },
        });
        // 重启补种：伴侣气泡待机时也要有“上次任务”，从库里恢复最近一条。
        try {
            const recent = await store.listTasks(1, 0);
            const last = recent[0];
            if (last && last.status !== 'running') {
                tracker.seedLastResult(finishedViewFromSession(last));
            }
        }
        catch (error) {
            log.warn('恢复上次任务快照失败:', error.message);
        }
        // 历史存量：把以前落下的无模型名任务按同会话时间最近的已知路由回填一次。
        try {
            const fixed = await store.backfillMissingModels();
            if (fixed > 0)
                log.info(`回填缺模型名的历史任务 ${fixed} 条`);
        }
        catch (error) {
            log.warn('回填模型名失败:', error.message);
        }
        async function persistTask(task) {
            // DSH 的 request/header 只在请求配置变化时才发——整轮零 header 的任务
            // 模型名为空（会话日志实证），落库前继承同会话最近一次已知路由。
            if (!task.model) {
                try {
                    const route = await store.lastKnownRoute(task.sessionId);
                    if (route) {
                        task.provider = route.provider;
                        task.model = route.model;
                    }
                }
                catch {
                    // 继承失败不拦持久化，宁可空着。
                }
            }
            await store.saveTask(task);
            // 失败/中断也进告警记录：气泡过去就查不到了，面板应能回看（设计稿「告警记录」）。
            if (task.status === 'failed' || task.status === 'interrupted') {
                const word = task.status === 'failed' ? '失败' : '中断';
                const name = task.project || task.model || task.id;
                await alertLog.record({
                    type: task.status,
                    level: 'error',
                    text: `任务${word} · ${name} · ${task.totalTokens.toLocaleString()} token`,
                    time: task.endTime ?? Date.now(),
                });
            }
            // 任务结束后补一次余额采样：单任务余额差可作费用估算的旁证（异步、失败不拦）。
            if (currentSettings.balance.enabled)
                void sampleBalance('task');
            ctx.emit(EVENTS.taskFinished, { task });
            log.info(`task ${task.id} ${task.status}: ${(task.totalTokens / 1000).toFixed(1)}k tok, ` +
                `${task.cost.toFixed(4)} ${currentSettings.currency}, tools ${task.toolCalls}(${task.toolFail} fail)`);
        }
        async function raiseAlert(alert) {
            lastAlert = alert;
            // 气泡/Toast 是瞬时的：同一时刻落一条可回查的记录（面板「告警记录」卡）。
            await alertLog.record({
                type: alert.kind === 'balance-low' ? 'balance' : 'budget',
                level: 'warn',
                text: alert.message,
                time: alert.time,
            });
            ctx.emit(EVENTS.budgetAlert, { alert });
            await tray.notify(alert.message);
            pushSnapshot();
            if (alertClearTimer !== null)
                clearTimeout(alertClearTimer);
            // 告警横幅停留 60 秒。
            alertClearTimer = setTimeout(() => {
                alertClearTimer = null;
                lastAlert = null;
                pushSnapshot();
            }, 60_000);
            alertClearTimer.unref?.();
        }
        // ---- ④ 皮肤 / UI 服务 / 托盘 ----
        const skins = new SkinRegistry();
        // 皮肤人设文案：manifest.labels 覆盖状态机默认的中性文案。
        const bootSkin = await skins.load(currentSettings.skin);
        machine.setLabels(bootSkin?.manifest.labels ?? {});
        // ---- ④a UI 增强：DSH 会话删除（会话管理）----
        // 宿主 registry 只有归档/置顶、没有删除；SessionDeleter 负责除名 +
        // 文件彻底删除 + 占用补删（细节见 src/ui-enhance/session-manager.ts 头注）。
        const sessionDeleter = new SessionDeleter({
            // cordis 的 ctx 是 Proxy：未声明 inject 就直读服务属性会同步抛
            // （cannot get property "workspaceRegistry" without inject）。ctx.get()
            // 是官方"无 inject 要求读取"通道：未提供/未激活返回 undefined，不抛。
            getRegistry: () => {
                const getter = ctx.get;
                if (typeof getter !== 'function')
                    return null;
                try {
                    return getter.call(ctx, 'workspaceRegistry') ?? null;
                }
                catch {
                    return null;
                }
            },
            queryActivity: async (sessionId) => {
                // 与宿主 archiveSession 同源的只读活动探测（不动归档集合、零副作用）。
                const waterfall = ctx.waterfall;
                if (typeof waterfall !== 'function')
                    return [];
                try {
                    const activity = await waterfall.call(ctx, 'workspace/session-activity', { sessionId }, () => Promise.resolve([]));
                    return Array.isArray(activity) ? activity : [];
                }
                catch {
                    return [];
                }
            },
            dshHome: process.env.DSH_HOME || join(homedir(), '.dsh'),
            pendingFile: join(dataDir, 'delete-pending.json'),
            isTrackedRunning: (sessionId) => tracker.activeView()?.sessionId === sessionId,
        });
        sessionDeleter.start();
        const petServer = new PetServer({
            snapshot: buildSnapshot,
            skins,
            history: async (limit, offset, filter) => filter
                ? store.queryTasks({ limit, offset, ...filter })
                : { tasks: await store.listTasks(limit, offset), total: await store.countTasks() },
            models: async () => {
                const seen = new Set(await store.listModels());
                const active = tracker.activeView();
                if (active && active.model)
                    seen.add(active.model);
                return [...seen].sort();
            },
            pricing: () => officialPricing.status(),
            refreshPricing: async () => {
                const result = await officialPricing.refresh();
                tracker.setPrices(effectivePrices());
                pushSnapshot();
                return { ok: result.ok, error: result.error };
            },
            holidays: () => getHolidayCalendarView(),
            syncHolidays: async () => {
                const now = new Date();
                const result = await syncHolidayCalendar(dataDir, [now.getFullYear(), now.getFullYear() + 1]);
                if (result.ok)
                    pushSnapshot();
                return result;
            },
            stats: (period) => computePeriodStats(store, period),
            statsSeries: (period) => computeSeries(store, period),
            ranking: (period) => computeRanking(store, period),
            balance: (force) => sampleBalance('manual', force),
            balanceSummary: (period) => balanceSummary(period),
            balanceSeries: (days) => balanceSeries(days),
            alerts: (limit) => alertLog.list(limit),
            retention: () => retentionView(),
            pruneRetention: () => pruneRetention(),
            updateSettings,
            togglePause: async () => {
                currentSettings.paused = !currentSettings.paused;
                if (!currentSettings.paused)
                    guard.resetTaskArming();
                await store.saveSettings(currentSettings);
                pushSnapshot();
                log.info(currentSettings.paused ? '统计已暂停' : '统计已恢复');
                return buildSnapshot();
            },
            mockStart: async (scenario) => {
                if (adapter instanceof MockDshAdapter) {
                    const ok = adapter.start(scenario);
                    return {
                        ok,
                        message: ok ? `模拟任务已启动: ${scenario}` : '模拟任务已在进行中',
                    };
                }
                return { ok: false, message: '当前适配层是 dsh（真实事件），无法模拟' };
            },
            exportSessions: (format, filter) => exportSessions(store, format, 5_000, filter),
            deleteDshSession: (sessionId) => sessionDeleter.delete(sessionId),
            listDshSessions: () => sessionDeleter.listSessions(),
            deleteDshSessions: (sessionIds) => sessionDeleter.deleteMany(sessionIds),
            searchHistory: (query) => searchHistory(ctx, query),
            resolveHistoryTurn: (sessionId, seq) => resolveHistoryTurn(ctx, sessionId, seq),
            quit: async () => {
                log.info('收到退出请求，卸载插件');
                void ctx.fiber.dispose();
            },
        });
        let serverUrl = '';
        if (config.server.enabled) {
            try {
                serverUrl = await petServer.start(config.server.host, config.server.port);
                log.info(`伴侣面板: ${serverUrl} （存储: ${storageBackend}）`);
            }
            catch (error) {
                log.warn(`UI 服务启动失败（${String(error)}），继续以纯日志模式运行`);
            }
        }
        const tray = new TrayController({
            serverUrl,
            toast: config.server.toast,
            dataDir,
            // shell 是能力开关；showPet 是总开关，初始关闭时不拉壳、后续可手动启动。
            shell: config.server.shell,
            enabled: currentSettings.showPet,
        });
        await tray.start();
        // ---- ⑤ 适配层（真实 / mock）----
        const adapter = config.adapter === 'mock'
            ? new MockDshAdapter({
                auto: config.mock.auto,
                intervalMs: config.mock.intervalMs,
                speed: config.mock.speed,
            })
            : new DshAdapter(ctx, { logEvents: config.logEvents });
        // 适配层事件 → 编排总线（真实与 mock 同一条链路）。
        const offAdapter = adapter.onEvent((event) => bus.emit(event));
        bus.on((event) => {
            if (currentSettings.paused)
                return;
            machine.handle(event);
            tracker.handle(event);
            if (event.kind === 'model-end') {
                const view = tracker.activeView();
                if (view) {
                    const alert = guard.checkTask(view.id, view.tokens.inputTokens, view.tokens.outputTokens, view.tokens.cachedTokens, view.model, view.provider);
                    if (alert)
                        void raiseAlert(alert);
                }
                pushSnapshot();
            }
            if (event.kind === 'task-start') {
                // 不再全局清空 guard 的去重标记：并行任务（多会话/子代理）下会把其它
                // 在跑任务的标记冲掉 → 重复告警（真实竞态）。改为 task-end 按 key 精准清理。
                lastAlert = null;
                pushSnapshot();
            }
            if (event.kind === 'task-end') {
                // 任务结束：只清该任务的去重标记（回收内存；taskKey 唯一，不误伤并行任务）。
                guard.clearTask(`${event.task.sessionId}:${event.task.turn}`);
                pushSnapshot();
            }
            if (event.kind === 'stream-activity' ||
                event.kind === 'tool-start' ||
                event.kind === 'tool-end' ||
                event.kind === 'model-start' ||
                event.kind === 'model-route') {
                pushSnapshot();
            }
        });
        // ---- ⑥ 快照与设置更新 ----
        function buildSnapshot() {
            return {
                plugin: 'dsh-companion',
                time: Date.now(),
                state: machine.current,
                label: machine.label,
                adapter: adapter.kind,
                paused: currentSettings.paused,
                task: tracker.activeView(),
                tasks: tracker.activeViews(),
                lastResult: tracker.lastFinishedView(),
                alert: lastAlert,
                settings: {
                    ...currentSettings,
                    modelPrices: { ...currentSettings.modelPrices },
                },
                currency: currentSettings.currency,
                holidays: getHolidayDates(),
                serverUrl,
            };
        }
        function pushSnapshot() {
            if (serverUrl)
                petServer.broadcast(buildSnapshot());
        }
        async function updateSettings(patch) {
            const next = { ...currentSettings };
            if (typeof patch.skin === 'string' && /^[A-Za-z0-9_-]+$/.test(patch.skin)) {
                const skin = await skins.load(patch.skin);
                if (skin) {
                    next.skin = patch.skin;
                    machine.setLabels(skin.manifest.labels ?? {});
                }
            }
            if (typeof patch.opacity === 'number' && patch.opacity >= 0.1 && patch.opacity <= 1) {
                next.opacity = patch.opacity;
            }
            if (typeof patch.scale === 'number' && patch.scale >= 0.2 && patch.scale <= 5) {
                next.scale = patch.scale;
            }
            // 面板字号：只影响面板文字（0.9..1.3）；不写伴侣 scale。
            if (patch.uiScale !== undefined)
                next.uiScale = clampUiScale(patch.uiScale);
            if (typeof patch.clickThrough === 'boolean')
                next.clickThrough = patch.clickThrough;
            if (typeof patch.privacyMode === 'boolean')
                next.privacyMode = patch.privacyMode;
            if (typeof patch.showPet === 'boolean') {
                next.showPet = patch.showPet;
                next.autoStart = patch.showPet;
            }
            else if (typeof patch.autoStart === 'boolean') {
                // 兼容旧客户端：autoStart 只是 showPet 的派生字段。
                next.showPet = patch.autoStart;
                next.autoStart = patch.autoStart;
            }
            if (typeof patch.showPetAvatar === 'boolean')
                next.showPetAvatar = patch.showPetAvatar;
            if (typeof patch.showStatusHud === 'boolean')
                next.showStatusHud = patch.showStatusHud;
            if (typeof patch.purePetMode === 'boolean') {
                // 兼容旧客户端的纯宠物模式：只留桌宠、不留状态。
                next.showPetAvatar = true;
                next.showStatusHud = !patch.purePetMode;
            }
            next.purePetMode = next.showPetAvatar && !next.showStatusHud;
            if (typeof patch.notify === 'boolean')
                next.notify = patch.notify;
            if (typeof patch.roam === 'boolean')
                next.roam = patch.roam;
            if (patch.restReminder && typeof patch.restReminder === 'object') {
                const rr = patch.restReminder;
                const interval = Number(rr.intervalMinutes);
                next.restReminder = {
                    enabled: typeof rr.enabled === 'boolean' ? rr.enabled : next.restReminder.enabled,
                    intervalMinutes: Number.isFinite(interval)
                        ? Math.min(480, Math.max(5, Math.round(interval)))
                        : next.restReminder.intervalMinutes,
                };
            }
            if (patch.currency === 'CNY' || patch.currency === 'USD')
                next.currency = patch.currency;
            if (patch.position && typeof patch.position === 'object') {
                const pos = patch.position;
                const x = Number(pos.x);
                const y = Number(pos.y);
                if (Number.isFinite(x) && Number.isFinite(y))
                    next.position = { x, y };
            }
            if (patch.budget && typeof patch.budget === 'object') {
                const budget = patch.budget;
                next.budget = {
                    taskMaxTokens: positiveOrNull(budget.taskMaxTokens),
                    taskMaxCost: positiveOrNull(budget.taskMaxCost),
                    dailyMaxTokens: positiveOrNull(budget.dailyMaxTokens),
                    dailyMaxCost: positiveOrNull(budget.dailyMaxCost),
                };
            }
            if (patch.balance && typeof patch.balance === 'object') {
                const balance = patch.balance;
                const threshold = Number(balance.lowBalance);
                next.balance = {
                    enabled: typeof balance.enabled === 'boolean' ? balance.enabled : next.balance.enabled,
                    intervalMinutes: clampBalanceMinutes(balance.intervalMinutes === undefined ? next.balance.intervalMinutes : balance.intervalMinutes),
                    // 0/负数/非法值 = 关；正数 = 阈值。
                    lowBalance: balance.lowBalance === undefined
                        ? next.balance.lowBalance
                        : Number.isFinite(threshold) && threshold > 0
                            ? threshold
                            : null,
                };
                // 阈值或开关变了 → 重新武装（新阈值立即生效，不用等余额回升）。
                lowBalanceArmed = true;
            }
            if (patch.retention && typeof patch.retention === 'object') {
                const retention = patch.retention;
                if (retention.months !== undefined) {
                    next.retention = { months: clampRetentionMonths(retention.months) };
                }
            }
            if (patch.modelPrices && typeof patch.modelPrices === 'object') {
                const parsed = parsePriceTable(patch.modelPrices);
                if (parsed)
                    next.modelPrices = parsed;
            }
            currentSettings = next;
            // 自定义行与货币都可能变，重算生效价格表（自定义 > 官方 > 内置）。
            tracker.setPrices(effectivePrices());
            await store.saveSettings(currentSettings);
            if (typeof patch.showPet === 'boolean' || typeof patch.autoStart === 'boolean') {
                // showPet 总开关：开 → 按需拉起壳；关 → 连托盘一起退出。
                tray.setEnabled(currentSettings.showPet);
            }
            scheduleBalanceSampling();
            scheduleRetentionPrune();
            pushSnapshot();
            return { ...currentSettings, modelPrices: { ...currentSettings.modelPrices } };
        }
        // ---- ⑦ 启动完成 ----
        officialPricing.start();
        log.info(`就绪: adapter=${adapter.kind} storage=${storageBackend} ui=${serverUrl || 'off'} skin=${currentSettings.skin}`);
        pushSnapshot();
        // ---- 卸载（可逆清理；顺序与初始化相反） ----
        return async () => {
            officialPricing.stop();
            if (balanceTimer !== null) {
                clearInterval(balanceTimer);
                balanceTimer = null;
            }
            if (balanceStartupTimer !== null) {
                clearTimeout(balanceStartupTimer);
                balanceStartupTimer = null;
            }
            if (retentionTimer !== null) {
                clearInterval(retentionTimer);
                retentionTimer = null;
            }
            if (retentionStartupTimer !== null) {
                clearTimeout(retentionStartupTimer);
                retentionStartupTimer = null;
            }
            if (alertClearTimer !== null)
                clearTimeout(alertClearTimer);
            await tracker.flushInterrupted();
            offAdapter();
            await adapter.dispose();
            bus.dispose();
            machine.dispose();
            tray.stop();
            sessionDeleter.stop();
            await petServer.stop();
            await store.close();
            log.info('已卸载：监听、服务、存储全部清理完毕');
        };
    });
}
// ---------------------------------------------------------------------------
// 帮助函数
// ---------------------------------------------------------------------------
function defaultDataDir() {
    const dshHome = process.env.DSH_HOME;
    if (dshHome)
        return join(dshHome, 'dsh-companion');
    return join(homedir(), '.dsh', 'dsh-companion');
}
function positiveOrNull(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0)
        return null;
    return num;
}
function parsePriceTable(value) {
    if (typeof value !== 'object' || value === null)
        return null;
    const table = {};
    for (const [model, price] of Object.entries(value)) {
        if (typeof price !== 'object' || price === null)
            continue;
        const input = Number(price.inputPerMillion);
        const output = Number(price.outputPerMillion);
        if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
            continue;
        }
        const cacheInput = Number(price.cacheInputPerMillion);
        table[model] = {
            inputPerMillion: input,
            outputPerMillion: output,
            ...(Number.isFinite(cacheInput) && cacheInput >= 0
                ? { cacheInputPerMillion: cacheInput }
                : {}),
        };
    }
    return table;
}
/** 一次性迁移：删掉与旧内置默认值原样一致的已退役模型行，用户真正自定义过的行保留。 */
function stripLegacyDefaults(table) {
    const next = {};
    for (const [model, price] of Object.entries(table)) {
        const legacy = LEGACY_DEFAULT_MODEL_PRICES[model];
        if (legacy &&
            price.inputPerMillion === legacy.inputPerMillion &&
            price.outputPerMillion === legacy.outputPerMillion &&
            price.cacheInputPerMillion === undefined) {
            continue;
        }
        next[model] = price;
    }
    return next;
}
