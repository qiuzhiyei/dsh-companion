/**
 * dsh-companion — 托盘控制器。
 *
 * 宿主（dsh-desktop-host，Node 模式进程）不向插件暴露 Electron 托盘 API
 * （托盘归 Electron 主进程私有），因此第一版托盘有两级实现：
 * 1. console 后端（默认）：没有原生托盘，动作只能从 /panel 面板与设置页端点触发，
 *    状态与告警打日志（宠物身上的右键菜单已于 2026-10-21 移除，别再指望它）；
 * 2. electron 后端（可选）：spawn Electron 壳进程（electron/main.cjs），
 *    由壳进程提供真正的托盘 + 透明置顶悬浮窗（同一 Web 页面）。
 *
 * 预算告警的 Windows Toast 也是这里 best-effort 触发（无需 Electron）。
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ensureElectronRuntime, resolveElectronSync } from './electron-runtime.js';
/**
 * Toast 限流：滚动 1 小时窗口内最多 max 条。
 * 旧实现是「每进程 8 条」——DSH 开一整天，前半天把额度用光后所有告警
 * （含余额低告警）永久静音。窗口滚动能防刷屏又不牺牲长会话的告警可达性。
 */
export class ToastLimiter {
    max;
    windowMs;
    now;
    stamps = [];
    constructor(max = 8, windowMs = 3_600_000, now = Date.now) {
        this.max = max;
        this.windowMs = windowMs;
        this.now = now;
    }
    /** 允许则记账并返回 true；窗口满返回 false。 */
    allow() {
        const now = this.now();
        // 淘汰窗口外的旧记录（stamps 单调递增，从头丢即可）。
        while (this.stamps.length > 0 && now - this.stamps[0] >= this.windowMs) {
            this.stamps.shift();
        }
        if (this.stamps.length >= this.max)
            return false;
        this.stamps.push(now);
        return true;
    }
}
export class TrayController {
    options;
    shellProcess = null;
    toastLimiter;
    /** dispose 之后不再拉起壳（下载可能还在途中）。 */
    stopped = false;
    /** 当前是否允许运行伴侣壳；false 时连托盘一起退出。 */
    wanted;
    starting = false;
    constructor(options) {
        this.options = options;
        this.toastLimiter = new ToastLimiter(8, 3_600_000, options.now ?? Date.now);
        this.wanted = options.shell === 'auto' && options.enabled !== false;
    }
    get backend() {
        return this.shellProcess && this.shellProcess.exitCode === null ? 'electron' : 'console';
    }
    /** 总开关：true 拉起壳，false 终止壳（托盘一并消失）。 */
    setEnabled(enabled) {
        this.wanted = this.options.shell === 'auto' && enabled;
        if (this.wanted)
            void this.start();
        else
            this.quitShell();
    }
    /** 尝试拉起 Electron 壳（wanted 且本机可解析 electron 时）。 */
    async start() {
        if (!this.wanted || this.stopped || this.starting || this.shellProcess)
            return;
        this.starting = true;
        try {
            await this.spawnElectronShell();
        }
        finally {
            this.starting = false;
        }
        if (this.backend === 'console') {
            console.log(`[dsh-companion] tray(console): 伴侣面板 ${this.options.serverUrl} | 面板菜单提供：显示/隐藏、暂停统计、历史任务、统计面板、设置、切换皮肤、导出数据、退出`);
        }
    }
    /** 关闭总开关时真正结束壳进程，避免“窗口关了托盘还在”。 */
    quitShell() {
        const child = this.shellProcess;
        this.shellProcess = null;
        if (child && child.exitCode === null) {
            try {
                child.kill();
            }
            catch {
                // 进程可能已退出。
            }
        }
    }
    /**
     * 解析 Electron 可执行文件并启动壳进程（桌面悬浮窗 + 托盘）。
     *
     * 注意：不能复用 DSH 宿主的 Electron exe——打包过的应用（app.asar）
     * 永远只运行自己的主程序，脚本参数只会撞单实例锁后退出。必须用
     * “发行版 electron”（默认应用，可跑任意脚本）。
     *
     * 来源三层（见 electron-runtime.ts）：环境变量 → 本地已装（开发态/用户自装）
     * → **按需自动下载**（一次性约 150 MB，缓存在 <dataDir>/runtime）。
     * 下载在后台进行，不阻塞插件启动；下完自动拉起壳。
     * 全都拿不到 → 浏览器页面模式（打印面板地址）。
     */
    async spawnElectronShell() {
        const local = resolveElectronSync(this.options.dataDir);
        if (local) {
            this.launchShell(local);
            return;
        }
        // 不能 await：首次运行要下 ~150 MB，await 会把插件启动一起卡住。
        // 后台获取，下完再拉起壳；dispose 之后不再拉起（见 stop()）。
        void this.provisionAndLaunch();
    }
    /** 后台获取运行时并拉起壳（失败只影响桌宠，不影响插件本体）。 */
    async provisionAndLaunch() {
        console.log('[dsh-companion] 本机暂无 Electron 运行时，后台自动获取中（桌面桌宠装好后会自动出现）…');
        try {
            const bin = await ensureElectronRuntime({
                dataDir: this.options.dataDir,
                log: {
                    info: (message) => console.log(`[dsh-companion] ${message}`),
                    warn: (message) => console.warn(`[dsh-companion] ${message}`),
                },
            });
            if (bin && !this.stopped && this.wanted)
                this.launchShell(bin);
        }
        catch (error) {
            console.warn('[dsh-companion] 自动获取 Electron 运行时失败，伴侣以浏览器页面模式运行：' +
                this.options.serverUrl +
                ' (' +
                String(error) +
                ')');
        }
    }
    /** 真正 spawn 壳进程（Electron 运行时已就绪）。 */
    launchShell(electronBin) {
        const electronDir = dirname(fileURLToPath(new URL('../../electron/main.cjs', import.meta.url)));
        const shellScript = join(electronDir, 'main.cjs');
        try {
            // 去掉 ELECTRON_RUN_AS_NODE，否则子进程仍是 node 模式（无窗口无托盘）。
            const childEnv = { ...process.env, PET_URL: this.options.serverUrl };
            delete childEnv.ELECTRON_RUN_AS_NODE;
            const child = spawn(electronBin, [shellScript], {
                cwd: electronDir,
                env: childEnv,
                stdio: 'ignore',
                detached: true,
            });
            child.once('error', (error) => {
                console.warn(`[dsh-companion] electron 壳启动失败: ${String(error)}`);
                this.shellProcess = null;
            });
            child.once('exit', (code) => {
                console.log(`[dsh-companion] electron 壳退出 (code=${code})`);
                this.shellProcess = null;
            });
            child.unref();
            this.shellProcess = child;
            console.log(`[dsh-companion] electron 伴侣壳已启动 → ${this.options.serverUrl}`);
        }
        catch (error) {
            console.warn(`[dsh-companion] spawn electron 失败: ${String(error)}`);
        }
    }
    /** 预算告警通知：日志 + Windows Toast（best-effort；每小时最多 8 条防刷屏）。 */
    async notify(message) {
        console.warn(`[dsh-companion] ⚠ ${message}`);
        if (this.options.toast && this.toastLimiter.allow()) {
            await this.windowsToast(message);
        }
    }
    stop() {
        this.stopped = true;
        if (this.shellProcess && this.shellProcess.exitCode === null) {
            // 插件卸载是壳自己随后感知服务消失；这里不主动杀用户窗口。
            this.shellProcess.unref();
        }
        this.shellProcess = null;
    }
    /** Windows Toast（PowerShell + WinRT，失败静默）。 */
    async windowsToast(message) {
        if (process.platform !== 'win32')
            return;
        const safe = message.replaceAll("'", '’').replaceAll('"', '”').replaceAll('\n', ' ');
        const script = [
            `$ErrorActionPreference='Stop'`,
            `try {`,
            `  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null`,
            `  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime] | Out-Null`,
            `  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument`,
            `  $xml.LoadXml('<toast><visual><binding template="ToastText02"><text id="1">DSH 伴侣</text><text id="2">${safe}</text></binding></visual></toast>')`,
            `  $toast = New-Object Windows.UI.Notifications.ToastNotification $xml`,
            `  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($toast)`,
            `} catch { exit 0 }`,
        ].join('\n');
        try {
            await new Promise((resolvePromise) => {
                const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { stdio: 'ignore', windowsHide: true });
                const done = () => resolvePromise();
                child.once('error', done);
                child.once('exit', done);
                setTimeout(done, 4_000).unref();
            });
        }
        catch {
            // Toast 彻底不可用时静默：日志已兜底。
        }
    }
}
