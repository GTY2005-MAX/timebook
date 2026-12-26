import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];

function check(condition, message) {
  if (!condition) throw new Error(message);
  checks.push(message);
  console.log(`  ✓ ${message}`);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function findBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  return candidates.find((candidate) => existsSync(candidate));
}

async function waitForHttp(url, attempts = 80) {
  let lastError;
  for (let index = 0; index < attempts; index += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch (error) {
      lastError = error;
    }
    await delay(150);
  }
  throw lastError ?? new Error(`等待服务超时：${url}`);
}

class CdpClient {
  constructor(webSocketUrl) {
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.socket = new WebSocket(webSocketUrl);
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const handleOpen = () => {
        cleanup();
        resolve();
      };
      const handleError = () => {
        cleanup();
        reject(new Error('无法连接浏览器调试端口'));
      };
      const handleClose = () => {
        cleanup();
        reject(new Error('浏览器调试连接在就绪前关闭'));
      };
      const cleanup = () => {
        this.socket.removeEventListener('open', handleOpen);
        this.socket.removeEventListener('error', handleError);
        this.socket.removeEventListener('close', handleClose);
      };

      this.socket.addEventListener('open', handleOpen);
      this.socket.addEventListener('error', handleError);
      this.socket.addEventListener('close', handleClose);
    });
    this.socket.addEventListener('close', (event) => {
      const error = new Error(
        `浏览器调试连接已关闭（代码 ${event.code}）`,
      );
      for (const handler of this.pending.values()) {
        handler.reject(error);
      }
      this.pending.clear();
    });

    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const handler = this.pending.get(message.id);
        if (!handler) return;
        this.pending.delete(message.id);
        if (message.error) {
          handler.reject(new Error(message.error.message));
        } else {
          handler.resolve(message.result);
        }
        return;
      }

      for (const listener of this.listeners.get(message.method) ?? []) {
        listener(message.params ?? {});
      }
    });
  }

  on(method, listener) {
    const handlers = this.listeners.get(method) ?? [];
    handlers.push(listener);
    this.listeners.set(method, handlers);
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket.close();
  }
}

async function run() {
  const browserPath = findBrowser();
  if (!browserPath) {
    throw new Error(
      '未找到 Chrome/Edge/Chromium。可通过 BROWSER_PATH 指定浏览器可执行文件。',
    );
  }

  const [appPort, debugPort] = await Promise.all([
    getFreePort(),
    getFreePort(),
  ]);
  const appUrl = `http://127.0.0.1:${appPort}/`;
  const profileDir = mkdtempSync(path.join(tmpdir(), 'timebook-e2e-'));

  const server = spawn(
    process.execPath,
    [
      path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'),
      'preview',
      '--host',
      '127.0.0.1',
      '--port',
      String(appPort),
      '--strictPort',
      '--bypass-lock',
    ],
    { cwd: root, stdio: 'ignore', windowsHide: true },
  );

  const browser = spawn(
    browserPath,
    [
      '--headless=new',
      '--disable-gpu',
      '--disable-software-rasterizer',
      '--disable-dev-shm-usage',
      // 受限的 Windows 环境可能无法启动独立 GPU 子进程。
      '--in-process-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-allow-origins=*',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );

  let client;
  try {
    await waitForHttp(appUrl);
    const versionResponse = await waitForHttp(
      `http://127.0.0.1:${debugPort}/json/version`,
    );
    const version = await versionResponse.json();
    client = new CdpClient(version.webSocketDebuggerUrl);
    await client.connect();

    const { targetId } = await client.send('Target.createTarget', {
      url: 'about:blank',
    });
    const targets = await (
      await fetch(`http://127.0.0.1:${debugPort}/json/list`)
    ).json();
    const target = targets.find((item) => item.id === targetId);
    if (!target) throw new Error('无法创建浏览器测试页面');

    const page = new CdpClient(target.webSocketDebuggerUrl);
    await page.connect();

    const browserErrors = [];
    const dialogs = [];
    page.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      browserErrors.push(
        exceptionDetails?.exception?.description ??
          exceptionDetails?.text ??
          '未知页面异常',
      );
    });
    page.on('Runtime.consoleAPICalled', ({ type, args }) => {
      if (type !== 'error') return;
      browserErrors.push(
        args.map((item) => item.value ?? item.description ?? '').join(' '),
      );
    });
    page.on('Log.entryAdded', ({ entry }) => {
      if (entry.level === 'error') browserErrors.push(entry.text);
    });
    page.on('Page.javascriptDialogOpening', async (dialog) => {
      dialogs.push(dialog.message);
      await page.send('Page.handleJavaScriptDialog', { accept: true });
    });

    await Promise.all([
      page.send('Page.enable'),
      page.send('Runtime.enable'),
      page.send('Log.enable'),
    ]);

    async function evaluate(expression) {
      const result = await page.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description ??
            result.exceptionDetails.text,
        );
      }
      return result.result.value;
    }

    async function navigate(url) {
      const loaded = new Promise((resolve) => {
        const handler = () => resolve();
        page.on('Page.loadEventFired', handler);
      });
      await page.send('Page.navigate', { url });
      await loaded;
      await delay(80);
    }

    async function reload() {
      const loaded = new Promise((resolve) => {
        const handler = () => resolve();
        page.on('Page.loadEventFired', handler);
      });
      await page.send('Page.reload', { ignoreCache: true });
      await loaded;
      await delay(80);
    }

    async function waitFor(expression, message, attempts = 50) {
      for (let index = 0; index < attempts; index += 1) {
        if (await evaluate(expression)) return;
        await delay(80);
      }
      throw new Error(message);
    }

    console.log('\n计时本端到端冒烟检查');

    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await navigate(appUrl);
    await evaluate('localStorage.clear()');
    await navigate(appUrl);

    const initial = await evaluate(`(() => {
      const start = document.querySelector('#start-time');
      const end = document.querySelector('#end-time');
      const recordDate = document.querySelector('#start-date');
      const endRecordDate = document.querySelector('#end-date');
      const dateControl = document.querySelector('.timer-date-control');
      const dateBounds = dateControl?.getBoundingClientRect();
      const activity = document.querySelector('#activity');
      const durationPanel = document.querySelector('.duration-panel');
      const nav = document.querySelector('.site-nav');
      const brand = document.querySelector('.brand');
      const navBounds = nav?.getBoundingClientRect();
      const brandBounds = brand?.getBoundingClientRect();
      const transferTrigger = document.querySelector('.record-transfer-trigger');
      const transferBounds = transferTrigger?.getBoundingClientRect();
      const activeHeading = document.querySelector('.page-panel[data-active="true"] h1');
      const addHabitButton = document.querySelector('.timer-page .habit-add');
      const addHabitPlus = addHabitButton?.querySelector('span');
      const currentDate = new Date();
      const expectedDateValue = [
        currentDate.getFullYear(),
        String(currentDate.getMonth() + 1).padStart(2, '0'),
        String(currentDate.getDate()).padStart(2, '0'),
      ].join('-');
      const expectedDateLabel = \`\${currentDate.getFullYear()}年\${currentDate.getMonth() + 1}月\${currentDate.getDate()}日\`;
      const rootStyle = getComputedStyle(document.documentElement);
      const readColor = (name) => {
        const value = rootStyle.getPropertyValue(name).trim().toLowerCase();
        return /^#[0-9a-f]{3}$/.test(value)
          ? \`#\${value[1]}\${value[1]}\${value[2]}\${value[2]}\${value[3]}\${value[3]}\`
          : value;
      };
      return {
        heading: activeHeading?.textContent,
        headingHidden: activeHeading?.classList.contains('sr-only'),
        activityLabelHidden: document.querySelector('label[for="activity"]')?.classList.contains('sr-only'),
        detailLabelHidden: document.querySelector('label[for="detail"]')?.classList.contains('sr-only'),
        durationLabelRemoved: !document.querySelector('.duration-panel__label'),
        durationPanelLabel: durationPanel?.getAttribute('aria-label'),
        manageHabitsLinkRemoved: ![...document.querySelectorAll('a')].some((link) => link.textContent?.trim() === '管理常做事项'),
        oldHabitHelperRemoved: !document.querySelector('#activity-help') && ![...document.querySelectorAll('a')].some((link) => link.textContent?.trim() === '添加常做事项'),
        emptyHabitPicks: document.querySelectorAll('.timer-page .habit-pick').length === 0,
        addHabitButton: {
          ariaLabel: addHabitButton?.getAttribute('aria-label'),
          text: addHabitButton?.textContent?.trim(),
          borderStyle: addHabitButton ? getComputedStyle(addHabitButton).borderStyle : '',
          borderWidth: addHabitButton ? getComputedStyle(addHabitButton).borderWidth : '',
          plusFontWeight: addHabitPlus ? Number(getComputedStyle(addHabitPlus).fontWeight) : 0,
        },
        adjustTimeHintRemoved: ![...document.querySelectorAll('p')].some((item) => item.textContent?.trim() === '结束时间可随时手动调整'),
        hash: location.hash,
        startType: start?.type,
        endType: end?.type,
        startValue: start?.value,
        endValue: end?.value,
        dateType: recordDate?.type,
        dateInputValue: recordDate?.value,
        endDateInputValue: endRecordDate?.value,
        dateDisplayValues: [...document.querySelectorAll('.timer-date-control .current-date-control__value')]
          .map((node) => node.textContent?.trim()),
        datePrefixRemoved: !document.querySelector('.timer-page .current-date-control__prefix') &&
          !document.querySelector('.timer-page')?.textContent?.includes('当前日期'),
        dateUnderline: document.querySelector('.timer-date-control .current-date-control__value')
          ? getComputedStyle(document.querySelector('.timer-date-control .current-date-control__value')).textDecorationLine
          : '',
        dateClickTarget: Boolean(dateBounds) &&
          document.elementFromPoint(
            (dateBounds.left + dateBounds.right) / 2,
            (dateBounds.top + dateBounds.bottom) / 2,
          )?.id === 'start-date',
        expectedDateValue,
        expectedDateLabel,
        startLabelHidden: document.querySelector('label[for="start-time"]')?.classList.contains('sr-only'),
        endLabelHidden: document.querySelector('label[for="end-time"]')?.classList.contains('sr-only'),
        activityTag: activity?.tagName,
        activityWhiteSpace: activity ? getComputedStyle(activity).whiteSpace : '',
        activityOverflowWrap: activity ? getComputedStyle(activity).overflowWrap : '',
        pageScrollLocked: getComputedStyle(document.body).overflow === 'hidden' &&
          document.documentElement.scrollHeight <= window.innerHeight &&
          document.body.scrollHeight <= window.innerHeight,
        nav: [...document.querySelectorAll('.site-nav__link')].map((node) => node.textContent?.trim()),
        navWidths: [...document.querySelectorAll('.site-nav__link')]
          .map((node) => node.getBoundingClientRect().width),
        navFixed: nav ? getComputedStyle(nav).position === 'fixed' : false,
        navAtBottom: Boolean(navBounds) && Math.abs(window.innerHeight - navBounds.bottom) <= 1,
        navBorderRemoved: nav ? getComputedStyle(nav).borderTopWidth === '0px' : false,
        footerRemoved: !document.querySelector('.site-footer'),
        brandCentered: Boolean(brandBounds) &&
          Math.abs((brandBounds.left + brandBounds.right) / 2 - window.innerWidth / 2) <= 1,
        transferTrigger: {
          text: transferTrigger?.textContent?.trim(),
          ariaHaspopup: transferTrigger?.getAttribute('aria-haspopup'),
          visible: Boolean(transferTrigger?.offsetWidth && transferTrigger?.offsetHeight),
          atTopRight: Boolean(transferBounds) &&
            Math.abs(window.innerWidth - transferBounds.right - 16) <= 1,
          separatedFromBrand: Boolean(brandBounds && transferBounds) &&
            brandBounds.right + 4 <= transferBounds.left,
        },
        palette: {
          bg: readColor('--color-bg'),
          surface: readColor('--color-surface'),
          text: readColor('--color-text'),
          muted: readColor('--color-muted'),
          line: readColor('--color-line'),
          accent: readColor('--color-accent'),
          accentHover: readColor('--color-accent-hover'),
          accentSoft: readColor('--color-accent-soft'),
          danger: readColor('--color-danger'),
        },
      };
    })()`);
    check(
      initial.heading === '时间记录' && initial.headingHidden,
      '计时页删除可见标题并直接显示表单',
    );
    check(
      initial.transferTrigger.text === '导入与导出' &&
        initial.transferTrigger.ariaHaspopup === 'dialog' &&
        initial.transferTrigger.visible &&
        initial.transferTrigger.atTopRight &&
        initial.transferTrigger.separatedFromBrand,
      '顶部栏右上角显示导入与导出入口且与居中品牌不重叠',
    );
    check(
      JSON.stringify(initial.palette) ===
        JSON.stringify({
          bg: '#fbf8f3',
          surface: '#ffffff',
          text: '#211e1a',
          muted: '#6e665c',
          line: '#e8e0d5',
          accent: '#a65a3a',
          accentHover: '#8a4830',
          accentSoft: '#f5e9e1',
          danger: '#b3261e',
        }),
      '全局配色与暖色手账主题完全一致',
    );
    const iconMetadata = await evaluate(`(async () => {
      const href = (selector) => document.querySelector(selector)?.getAttribute('href') ?? '';
      const manifestHref = href('link[rel="manifest"]');
      const manifest = await fetch(manifestHref).then((response) => response.json());
      const appleHref = href('link[rel="apple-touch-icon"]');
      const fallbackHref = href('link[rel="icon"][type="image/png"]');
      const svgHref = href('link[rel="icon"][type="image/svg+xml"]');
      const urls = [
        appleHref,
        fallbackHref,
        svgHref,
        manifest.icons[0].src,
        manifest.icons[1].src,
      ];
      const responses = await Promise.all(urls.map((url) => fetch(url)));
      const pngInfo = async (url) => {
        const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
        const view = new DataView(bytes.buffer);
        return {
          width: view.getUint32(16),
          height: view.getUint32(20),
          colorType: bytes[25],
        };
      };
      return {
        appleHref,
        appleSizes: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('sizes'),
        fallbackHref,
        fallbackSizes: document.querySelector('link[rel="icon"][type="image/png"]')?.getAttribute('sizes'),
        svgHref,
        applicationName: document.querySelector('meta[name="application-name"]')?.getAttribute('content'),
        appleTitle: document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute('content'),
        manifest,
        responseStatuses: responses.map((response) => response.status),
        pngs: {
          apple: await pngInfo(appleHref),
          favicon: await pngInfo(fallbackHref),
          icon192: await pngInfo(manifest.icons[0].src),
          icon512: await pngInfo(manifest.icons[1].src),
        },
      };
    })()`);
    check(
      iconMetadata.appleHref === './apple-touch-icon.png?v=2' &&
        iconMetadata.appleSizes === '180x180' &&
        iconMetadata.fallbackHref === './favicon-32.png?v=2' &&
        iconMetadata.fallbackSizes === '32x32' &&
        iconMetadata.svgHref === './favicon.svg?v=2' &&
        iconMetadata.applicationName === '计时本' &&
        iconMetadata.appleTitle === '计时本' &&
        iconMetadata.manifest.name === '计时本' &&
        iconMetadata.manifest.short_name === '计时本' &&
        iconMetadata.manifest.start_url === './#/' &&
        iconMetadata.manifest.theme_color === '#FBF8F3' &&
        iconMetadata.manifest.background_color === '#FBF8F3' &&
        iconMetadata.responseStatuses.every((status) => status === 200) &&
        iconMetadata.pngs.apple.width === 180 &&
        iconMetadata.pngs.apple.height === 180 &&
        iconMetadata.pngs.favicon.width === 32 &&
        iconMetadata.pngs.favicon.height === 32 &&
        iconMetadata.pngs.icon192.width === 192 &&
        iconMetadata.pngs.icon192.height === 192 &&
        iconMetadata.pngs.icon512.width === 512 &&
        iconMetadata.pngs.icon512.height === 512 &&
        Object.values(iconMetadata.pngs).every((png) => png.colorType === 2),
      'iPhone 书签图标、PNG 尺寸、无透明通道与 Web App Manifest 完整有效',
    );
    check(
      initial.activityLabelHidden &&
        initial.detailLabelHidden &&
        initial.durationLabelRemoved &&
        initial.durationPanelLabel === '总时长' &&
        initial.manageHabitsLinkRemoved &&
        initial.oldHabitHelperRemoved &&
        initial.emptyHabitPicks &&
        initial.addHabitButton.ariaLabel === '添加常做事项' &&
        initial.addHabitButton.text === '+' &&
        initial.addHabitButton.borderStyle === 'dashed' &&
        parseFloat(initial.addHabitButton.borderWidth) >= 1 &&
        initial.addHabitButton.plusFontWeight >= 700 &&
        initial.adjustTimeHintRemoved &&
        initial.pageScrollLocked,
      '计时页文案精简、添加常做事项虚线加号按钮完整且页面锁定在视口内',
    );
    check(
      initial.hash === '#/' || initial.hash === '',
      '默认路由进入计时页',
    );
    check(
      initial.startType === 'time' && initial.endType === 'time',
      '起止时间均为仅填写时分的 time 输入框',
    );
    check(
      /^\d{2}:\d{2}$/.test(initial.startValue) &&
        initial.startValue === initial.endValue,
      '开始和结束时间默认初始化为同一当前时分',
    );
    check(
      initial.dateType === 'date' &&
        initial.datePrefixRemoved &&
        initial.dateInputValue === initial.expectedDateValue &&
        initial.endDateInputValue === initial.expectedDateValue &&
        JSON.stringify(initial.dateDisplayValues) ===
          JSON.stringify([initial.expectedDateLabel, initial.expectedDateLabel]) &&
        initial.dateUnderline === 'none' &&
        initial.dateClickTarget &&
        initial.startLabelHidden &&
        initial.endLabelHidden,
      '开始与结束日期各自按年月日显示并默认当天，当前日期文字与时间标签已隐藏',
    );
    const customRecordDate = await evaluate(`(() => {
      const input = document.querySelector('#start-date');
      const chosen = new Date();
      chosen.setDate(chosen.getDate() - 3);
      const value = [
        chosen.getFullYear(),
        String(chosen.getMonth() + 1).padStart(2, '0'),
        String(chosen.getDate()).padStart(2, '0'),
      ].join('-');
      const label = \`\${chosen.getFullYear()}年\${chosen.getMonth() + 1}月\${chosen.getDate()}日\`;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return new Promise((resolve) => setTimeout(() => resolve({
        value,
        label,
        inputValue: input.value,
        displayed: document.querySelector('.timer-date-control .current-date-control__value')?.textContent?.trim(),
      }), 40));
    })()`);
    check(
      customRecordDate.inputValue === customRecordDate.value &&
        customRecordDate.displayed === customRecordDate.label,
      '点击日期并选择后显示内容会同步为所选年月日',
    );
    check(
      initial.activityTag === 'TEXTAREA' &&
        initial.activityWhiteSpace === 'pre-wrap' &&
        initial.activityOverflowWrap === 'anywhere',
      '事项输入框为支持自动换行的多行文本域',
    );
    await delay(1_100);
    const endAfterWait = await evaluate(
      "document.querySelector('#end-time').value",
    );
    check(
      endAfterWait === initial.endValue,
      '结束时间不会随页面停留自动刷新',
    );
    check(
      JSON.stringify(initial.nav) ===
        JSON.stringify(['事项', '计划', '总结', '实际']) &&
        Math.max(...initial.navWidths) - Math.min(...initial.navWidths) <= 1,
      '底部导航按事项、计划、总结、实际排列',
    );
    check(
      initial.navFixed &&
        initial.navAtBottom &&
        initial.navBorderRemoved &&
        initial.footerRemoved &&
        initial.brandCentered,
      '底栏固定且无横线，页脚文字已删除，“计时本”居中',
    );

    const durationResult = await evaluate(`(() => {
      const setInput = (selector, value) => {
        const input = document.querySelector(selector);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setInput('#start-date', ${JSON.stringify(customRecordDate.value)});
      setInput('#end-date', ${JSON.stringify(customRecordDate.value)});
      setInput('#start-time', '09:30');
      setInput('#end-time', '10:45');
      return new Promise((resolve) => setTimeout(() => resolve(
        document.querySelector('.duration-panel__value')?.textContent?.trim()
      ), 40));
    })()`);
    check(durationResult === '1小时15分钟', '修改起止时间后实时显示 1小时15分钟');

    const reversed = await evaluate(`(() => {
      const input = document.querySelector('#end-time');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '09:00');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return new Promise((resolve) => setTimeout(() => {
        const startDate = document.querySelector('#start-date');
        const expectedEnd = new Date(startDate.value + 'T00:00');
        expectedEnd.setDate(expectedEnd.getDate() + 1);
        const expectedEndValue = [
          expectedEnd.getFullYear(),
          String(expectedEnd.getMonth() + 1).padStart(2, '0'),
          String(expectedEnd.getDate()).padStart(2, '0'),
        ].join('-');
        resolve({
          error: document.querySelector('#time-error')?.textContent?.trim(),
          disabled: document.querySelector('button[type="submit"]')?.disabled,
          endDate: document.querySelector('#end-date')?.value,
          expectedEndValue,
          duration: document.querySelector('.duration-panel__value')?.textContent?.trim(),
        });
      }, 40));
    })()`);
    check(
      !reversed.error &&
        !reversed.disabled &&
        reversed.endDate === reversed.expectedEndValue &&
        reversed.duration === '23小时30分钟',
      '相同日期下结束时刻早于开始时刻时默认顺延到后一天',
    );

    const manuallySameDay = await evaluate(`(() => {
      const startDate = document.querySelector('#start-date');
      const input = document.querySelector('#end-date');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, startDate.value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return new Promise((resolve) => setTimeout(() => resolve({
        error: document.querySelector('#time-error')?.textContent?.trim(),
        disabled: document.querySelector('button[type="submit"]')?.disabled,
        endDate: input.value,
      }), 40));
    })()`);
    check(
      manuallySameDay.endDate === customRecordDate.value &&
        manuallySameDay.error === '结束时间不能早于开始时间' &&
        manuallySameDay.disabled,
      '主动选择较早结束日期时不会被自动改写，并阻止无效记录',
    );

    await evaluate(`(() => {
      const input = document.querySelector('#end-time');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '10:45');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const activity = document.querySelector('#activity');
      const activitySetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      activitySetter.call(activity, '正在填写的事项');
      activity.dispatchEvent(new Event('input', { bubbles: true }));
      activity.dispatchEvent(new Event('change', { bubbles: true }));
      const detail = document.querySelector('#detail');
      const detailSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      detailSetter.call(detail, '正在填写的具体做法');
      detail.dispatchEvent(new Event('input', { bubbles: true }));
      detail.dispatchEvent(new Event('change', { bubbles: true }));
      location.hash = '#/habits';
    })()`);
    await waitFor(
      "location.hash === '#/' && document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '时间记录'",
      '旧常做事项地址未回到计时页',
    );
    const oldHabitsRoute = await evaluate(`({
      hash: location.hash,
      oldPageAbsent: !document.querySelector('.habits-page') && !document.querySelector('#new-habit'),
      navCount: document.querySelectorAll('.site-nav__link').length,
      panelCount: document.querySelectorAll('.page-panel').length,
    })`);
    check(
      oldHabitsRoute.hash === '#/' &&
        oldHabitsRoute.oldPageAbsent &&
        oldHabitsRoute.navCount === 4 &&
        oldHabitsRoute.panelCount === 4,
      '常做事项页已移除，主导航保留事项、计划、总结和实际',
    );

    await evaluate("document.querySelector('.timer-page .habit-add').click()");
    await waitFor(
      "Boolean(document.querySelector('.habit-sheet[role=\"dialog\"]'))",
      '未弹出添加常做事项底部弹层',
    );
    const addSheet = await evaluate(`(() => {
      const sheet = document.querySelector('.habit-sheet');
      const input = sheet?.querySelector('input');
      const bounds = sheet?.getBoundingClientRect();
      return {
        role: sheet?.getAttribute('role'),
        modal: sheet?.getAttribute('aria-modal'),
        title: sheet?.querySelector('h2')?.textContent?.trim(),
        inputFocused: document.activeElement === input,
        detailLabel: sheet?.querySelector('textarea')?.labels?.[0]?.textContent?.trim(),
        detailTag: sheet?.querySelector('textarea')?.tagName,
        rootInert: document.querySelector('#root')?.inert === true,
        anchoredBottom: Boolean(bounds) && Math.abs(bounds.bottom - window.innerHeight) <= 1,
      };
    })()`);
    check(
      addSheet.role === 'dialog' &&
        addSheet.modal === 'true' &&
        addSheet.title === '添加常做事项' &&
        addSheet.inputFocused &&
        addSheet.detailLabel === '具体做法' &&
        addSheet.detailTag === 'TEXTAREA' &&
        addSheet.rootInert &&
        addSheet.anchoredBottom,
      '加号按钮打开可聚焦、锁定背景并贴底的添加常做事项弹层',
    );

    async function fillHabitName(name) {
      await evaluate(`(() => {
        const input = document.querySelector('.habit-sheet input');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(name)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    }

    async function fillHabitDetail(detail) {
      await evaluate(`(() => {
        const input = document.querySelector('.habit-sheet textarea');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(detail)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    }

    async function submitHabitName(name, detail) {
      await fillHabitName(name);
      if (detail !== undefined) {
        await fillHabitDetail(detail);
      }
      await evaluate("document.querySelector('.habit-sheet form').requestSubmit()");
      await delay(50);
    }

    async function openAddHabitSheet() {
      await evaluate("document.querySelector('.timer-page .habit-add').click()");
      await waitFor(
        "Boolean(document.querySelector('.habit-sheet'))",
        '未再次打开添加常做事项弹层',
      );
    }

    await evaluate("document.querySelector('.habit-sheet form').requestSubmit()");
    await delay(30);
    const emptyHabitError = await evaluate(
      "document.querySelector('.habit-sheet .form-error')?.textContent?.trim()",
    );
    check(emptyHabitError === '名称不能为空', '空名称不会新增常做事项并显示校验错误');

    await submitHabitName('写周报', '  重点整理\n补充数据  ');
    await waitFor("!document.querySelector('.habit-sheet')", '新增后弹层未关闭');
    const afterFirstAdd = await evaluate(`({
      activity: document.querySelector('#activity')?.value,
      detail: document.querySelector('#detail')?.value,
      focusedAdd: document.activeElement?.classList.contains('habit-add'),
      names: [...document.querySelectorAll('.timer-page .habit-pick')].map((item) => item.textContent?.trim()),
      stored: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]'),
    })`);
    check(
      afterFirstAdd.activity === '正在填写的事项' &&
        afterFirstAdd.detail === '正在填写的具体做法' &&
        afterFirstAdd.names[0] === '写周报' &&
        afterFirstAdd.stored[0]?.detail === '重点整理\n补充数据' &&
        afterFirstAdd.focusedAdd,
      '新增常做事项保存具体做法且不修改当前事项与做法输入',
    );

    await openAddHabitSheet();
    await submitHabitName('阅读', '');
    await waitFor("!document.querySelector('.habit-sheet')", '第二项新增后弹层未关闭');
    await openAddHabitSheet();
    await submitHabitName('  写周报  ');
    const duplicateHabitError = await evaluate(`({
      error: document.querySelector('.habit-sheet .form-error')?.textContent?.trim(),
      inputInvalid: document.querySelector('.habit-sheet input')?.getAttribute('aria-invalid'),
    })`);
    check(
      duplicateHabitError.error === '已有同名事项' &&
        duplicateHabitError.inputInvalid === 'true',
      '新增常做事项忽略首尾空白并按名称去重',
    );
    await evaluate(`[...document.querySelectorAll('.habit-sheet button')]
      .find((button) => button.textContent?.trim() === '取消').click()`);
    await waitFor("!document.querySelector('.habit-sheet')", '取消后弹层未关闭');

    const habitsAfterAdd = await evaluate(`(() => {
      const buttons = [...document.querySelectorAll('.timer-page .habit-picks > button')];
      return {
        names: buttons.slice(0, -1).map((node) => node.textContent?.trim()),
        lastIsAdd: buttons.at(-1)?.classList.contains('habit-add'),
        addLabel: buttons.at(-1)?.getAttribute('aria-label'),
        activity: document.querySelector('#activity')?.value,
        detail: document.querySelector('#detail')?.value,
        storedDetails: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]').map((item) => item.detail),
      };
    })()`);
    check(
      JSON.stringify(habitsAfterAdd.names) ===
        JSON.stringify(['写周报', '阅读']) &&
        habitsAfterAdd.lastIsAdd &&
        habitsAfterAdd.addLabel === '添加常做事项' &&
        habitsAfterAdd.activity === '正在填写的事项' &&
        habitsAfterAdd.detail === '正在填写的具体做法' &&
        JSON.stringify(habitsAfterAdd.storedDetails) ===
          JSON.stringify(['重点整理\n补充数据', '']),
      '新增事项按保存顺序显示，虚线加号按钮始终位于所有快捷按钮之后',
    );

    async function longPressHabit(name, pointerType = 'touch') {
      await evaluate(`(() => {
        const button = [...document.querySelectorAll('.timer-page .habit-pick')]
          .find((item) => item.textContent?.trim() === ${JSON.stringify(name)});
        const init = {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId: 29,
          pointerType: ${JSON.stringify(pointerType)},
          isPrimary: true,
          clientX: 60,
          clientY: 80,
          button: 0,
          buttons: 1,
        };
        button.dispatchEvent(new PointerEvent('pointerdown', init));
      })()`);
      await delay(560);
      await waitFor(
        "Boolean(document.querySelector('.habit-sheet'))",
        '长按常做事项后未弹出管理弹层',
      );
      await evaluate(`(() => {
        const button = [...document.querySelectorAll('.timer-page .habit-pick')]
          .find((item) => item.textContent?.trim() === ${JSON.stringify(name)});
        button.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true,
          composed: true,
          pointerId: 29,
          pointerType: ${JSON.stringify(pointerType)},
          isPrimary: true,
          clientX: 60,
          clientY: 80,
          button: 0,
          buttons: 0,
        }));
      })()`);
      await delay(20);
    }

    await longPressHabit('阅读');
    const manageSheet = await evaluate(`(() => {
      const sheet = document.querySelector('.habit-sheet');
      const button = [...document.querySelectorAll('.timer-page .habit-pick')]
        .find((item) => item.textContent?.trim() === '阅读');
      return {
        title: sheet?.querySelector('h2')?.textContent?.trim(),
        actions: [...sheet.querySelectorAll('button')]
          .map((item) => item.textContent?.trim())
          .filter((text) => text && text !== '×'),
        focusedEdit: document.activeElement?.textContent?.trim() === '编辑',
        pressed: button?.getAttribute('aria-pressed'),
        activity: document.querySelector('#activity')?.value,
        detail: document.querySelector('#detail')?.value,
      };
    })()`);
    check(
      manageSheet.title === '阅读' &&
        JSON.stringify(manageSheet.actions) ===
          JSON.stringify(['编辑', '删除', '取消']) &&
        manageSheet.focusedEdit &&
        manageSheet.pressed === 'false' &&
        manageSheet.activity === '正在填写的事项' &&
        manageSheet.detail === '正在填写的具体做法',
      '触摸长按已有事项只打开管理弹层，不会误选或修改事项与具体做法',
    );

    await evaluate(`[...document.querySelectorAll('.habit-sheet button')]
      .find((button) => button.textContent?.trim() === '编辑').click()`);
    await waitFor(
      "document.querySelector('.habit-sheet h2')?.textContent?.trim() === '编辑常做事项'",
      '未进入常做事项编辑状态',
    );
    const editPrefill = await evaluate(`({
      name: document.querySelector('.habit-sheet input')?.value,
      detail: document.querySelector('.habit-sheet textarea')?.value,
    })`);
    check(
      editPrefill.name === '阅读' && editPrefill.detail === '',
      '进入编辑后同时预填事项名称与具体做法',
    );
    await submitHabitName('   ');
    const editEmptyError = await evaluate(
      "document.querySelector('.habit-sheet .form-error')?.textContent?.trim()",
    );
    await submitHabitName(' 写周报 ');
    const editDuplicateError = await evaluate(
      "document.querySelector('.habit-sheet .form-error')?.textContent?.trim()",
    );
    await submitHabitName('阅读资料');
    await waitFor("!document.querySelector('.habit-sheet')", '编辑保存后弹层未关闭');
    const editedHabits = await evaluate(`({
      names: [...document.querySelectorAll('.timer-page .habit-pick')].map((node) => node.textContent?.trim()),
      activity: document.querySelector('#activity')?.value,
      detail: document.querySelector('#detail')?.value,
      stored: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]'),
    })`);
    check(
      editEmptyError === '名称不能为空' &&
        editDuplicateError === '已有同名事项',
      '编辑常做事项会拦截空名称和重名名称',
    );
    check(
      JSON.stringify(editedHabits.names) ===
        JSON.stringify(['写周报', '阅读资料']) &&
        editedHabits.activity === '正在填写的事项' &&
        editedHabits.detail === '正在填写的具体做法' &&
        editedHabits.stored[1]?.name === '阅读资料' &&
        editedHabits.stored[1]?.detail === '',
      '编辑常做事项名称后不修改当前事项与具体做法输入',
    );

    await longPressHabit('写周报', 'mouse');
    await evaluate(`[...document.querySelectorAll('.habit-sheet button')]
      .find((button) => button.textContent?.trim() === '编辑').click()`);
    await waitFor(
      "document.querySelector('.habit-sheet h2')?.textContent?.trim() === '编辑常做事项'",
      '鼠标长按后未进入常做事项编辑状态',
    );
    await submitHabitName('写周报', '  新的写法\n第二步  ');
    await waitFor("!document.querySelector('.habit-sheet')", '鼠标长按编辑后弹层未关闭');
    const mouseLongPress = await evaluate(`({
      focused: document.activeElement?.textContent?.trim() === '写周报',
      name: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]')[0]?.name,
      detail: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]')[0]?.detail,
    })`);
    check(
      mouseLongPress.focused &&
        mouseLongPress.name === '写周报' &&
        mouseLongPress.detail === '新的写法\n第二步',
      '鼠标长按可同时编辑事项与具体做法，保存后焦点返回原按钮',
    );

    await evaluate(`(() => {
      const button = [...document.querySelectorAll('.timer-page .habit-pick')]
        .find((item) => item.textContent?.trim() === '写周报');
      button.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'F10',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }));
    })()`);
    await waitFor(
      "Boolean(document.querySelector('.habit-sheet'))",
      '键盘上下文菜单未打开常做事项管理弹层',
    );
    const keyboardSheetOpen = await evaluate(
      "document.querySelector('.habit-sheet h2')?.textContent?.trim() === '写周报'",
    );
    await evaluate(`(() => {
      const buttons = [...document.querySelectorAll('.habit-sheet button')];
      buttons.at(-1).click();
    })()`);
    await waitFor("!document.querySelector('.habit-sheet')", '键盘打开的管理弹层未关闭');
    check(keyboardSheetOpen, 'Shift+F10 可打开同一常做事项管理弹层');

    const timerWithHabits = await evaluate(`(() => {
      const input = document.querySelector('#activity');
      return {
        tag: input?.tagName,
        activityPlaceholder: input?.getAttribute('placeholder'),
        detailPlaceholder: document.querySelector('#detail')?.getAttribute('placeholder'),
        buttons: [...document.querySelectorAll('.timer-page .habit-picks > button')].map((item) => ({
          name: item.textContent?.trim(),
          add: item.classList.contains('habit-add'),
          userSelect: getComputedStyle(item).userSelect,
          webkitUserSelect: getComputedStyle(item).getPropertyValue('-webkit-user-select'),
        })),
      };
    })()`);
    check(
      timerWithHabits.tag === 'TEXTAREA' &&
        timerWithHabits.activityPlaceholder === '标题' &&
        timerWithHabits.detailPlaceholder === '内容' &&
        timerWithHabits.buttons.length === 3 &&
        timerWithHabits.buttons[0].name === '写周报' &&
        timerWithHabits.buttons[1].name === '阅读资料' &&
        timerWithHabits.buttons[2].add &&
        timerWithHabits.buttons.every(
          (button) =>
            button.userSelect === 'none' &&
            button.webkitUserSelect === 'none',
        ),
      '常做事项与加号按钮位于快捷区并禁止长按，事项与做法占位文字精简为标题和内容',
    );
    const timerOrder = await evaluate(`(() => {
      const selectors = [
        '.time-grid',
        '#activity',
        '.habit-picks',
        '#detail',
        '.duration-panel',
        '.form-actions',
      ];
      const boxes = selectors.map((selector) => document.querySelector(selector)?.getBoundingClientRect());
      return boxes.every(Boolean) &&
        boxes.every((box, index) => index === 0 || boxes[index - 1].bottom <= box.top + 1);
    })()`);
    check(
      timerOrder,
      '计时表单按要求排列为时间、事项、常做事项、具体做法、花费时间、记录',
    );

    const quickPick = await evaluate(`(() => {
      window.__hapticCalls = [];
      Object.defineProperty(navigator, 'vibrate', {
        configurable: true,
        value: (pattern) => {
          window.__hapticCalls.push(pattern);
          return true;
        },
      });
      const button = [...document.querySelectorAll('.timer-page .habit-pick')]
        .find((item) => item.textContent?.trim() === '写周报');
      button.click();
      return new Promise((resolve) => setTimeout(() => resolve({
        value: document.querySelector('#activity')?.value,
        detail: document.querySelector('#detail')?.value,
        pressed: button.getAttribute('aria-pressed'),
        hapticCalls: window.__hapticCalls,
      }), 50));
    })()`);
    check(
      quickPick.value === '写周报' &&
        quickPick.detail === '新的写法\n第二步' &&
        quickPick.pressed === 'true' &&
        quickPick.hapticCalls.includes(10),
      '点击常做事项按钮会同时填入事项与具体做法、标记选中并触发轻微震动',
    );
    const emptyDetailPick = await evaluate(`(() => {
      const button = [...document.querySelectorAll('.timer-page .habit-pick')]
        .find((item) => item.textContent?.trim() === '阅读资料');
      button.click();
      return new Promise((resolve) => setTimeout(() => resolve({
        value: document.querySelector('#activity')?.value,
        detail: document.querySelector('#detail')?.value,
        pressed: button.getAttribute('aria-pressed'),
      }), 50));
    })()`);
    check(
      emptyDetailPick.value === '阅读资料' &&
        emptyDetailPick.detail === '' &&
        emptyDetailPick.pressed === 'true',
      '点击未保存具体做法的常做事项会整体套用并清空当前做法',
    );

    const activityWrapping = await evaluate(`(() => {
      const input = document.querySelector('#activity');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, '写周报并逐项确认设计研发运营市场财务法务客服销售供应链以及后续执行计划和负责人安排确保所有事项都有明确结论完成时间与下一步行动');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return new Promise((resolve) => setTimeout(() => {
        const bounds = input.getBoundingClientRect();
        resolve({
          height: bounds.height,
          noHorizontalOverflow: input.scrollWidth <= input.clientWidth + 1,
          maxHeight: parseFloat(getComputedStyle(input).maxHeight),
        });
      }, 60));
    })()`);
    check(
      activityWrapping.height > 50 &&
        activityWrapping.height <= activityWrapping.maxHeight &&
        activityWrapping.noHorizontalOverflow,
      '事项文本超过行宽时自动换行并增高，不产生横向滚动',
    );

    await evaluate(`(() => {
      const setControl = (selector, value, prototype) => {
        const input = document.querySelector(selector);
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setControl('#start-time', '09:30', HTMLInputElement.prototype);
      setControl('#end-time', '10:45', HTMLInputElement.prototype);
      setControl('#start-date', ${JSON.stringify(customRecordDate.value)}, HTMLInputElement.prototype);
      setControl('#end-date', ${JSON.stringify(customRecordDate.value)}, HTMLInputElement.prototype);
      setControl('#activity', '写周报（临时补充）', HTMLTextAreaElement.prototype);
      const detail = document.querySelector('#detail');
      const textSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      textSetter.call(detail, '<script>alert(1)</script>\\n第二行 & "引用"');
      detail.dispatchEvent(new Event('input', { bubbles: true }));
      detail.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await delay(50);
    await evaluate("document.querySelector('.form-stack').requestSubmit()");
    await delay(80);

    const afterRecord = await evaluate(`(() => {
      const stored = JSON.parse(localStorage.getItem('timebook.records.v1') || '[]');
      const toast = document.querySelector('.toast');
      const toastBounds = toast?.getBoundingClientRect();
      return {
        toast: toast?.textContent?.trim(),
        toastCentered: Boolean(toastBounds) &&
          Math.abs((toastBounds.left + toastBounds.right) / 2 - window.innerWidth / 2) <= 1 &&
          Math.abs((toastBounds.top + toastBounds.bottom) / 2 - window.innerHeight / 2) <= 1,
        toastOpacity: toast ? parseFloat(getComputedStyle(toast).opacity) : 1,
        activity: document.querySelector('#activity')?.value,
        detail: document.querySelector('#detail')?.value,
        start: document.querySelector('#start-time')?.value,
        end: document.querySelector('#end-time')?.value,
        recordDate: document.querySelector('#start-date')?.value,
        endRecordDate: document.querySelector('#end-date')?.value,
        recordDateLabel: document.querySelector('.timer-date-control .current-date-control__value')?.textContent?.trim(),
        summaryButtons: document.querySelectorAll('.summary-page .daily-toggle').length,
        stored,
      };
    })()`);
    const storedRecord = afterRecord.stored[0];
    const createdAt = storedRecord
      ? new Date(storedRecord.createdAt)
      : null;
    const savedAtStamp = createdAt
      ? [
          createdAt.getFullYear(),
          String(createdAt.getMonth() + 1).padStart(2, '0'),
          String(createdAt.getDate()).padStart(2, '0'),
        ].join('-')
      : '';
    const savedAtLabel = createdAt
      ? `${createdAt.getFullYear()}年${createdAt.getMonth() + 1}月${createdAt.getDate()}日`
      : '';
    const expectedRecordDate = customRecordDate.label;
    check(
      afterRecord.toast === '已记录' &&
        afterRecord.toastCentered &&
        afterRecord.toastOpacity >= 0.65 &&
        afterRecord.toastOpacity < 0.85,
      '保存记录后提示位于视口正中且整体半透明',
    );
    check(
      afterRecord.activity === '' &&
        afterRecord.detail === '' &&
        /^\d{2}:\d{2}$/.test(afterRecord.start) &&
        afterRecord.start === afterRecord.end &&
        afterRecord.recordDate === savedAtStamp &&
        afterRecord.endRecordDate === savedAtStamp &&
        afterRecord.recordDateLabel === savedAtLabel &&
        afterRecord.summaryButtons === 1,
      '保存后表单与日期重置且每日总结立即生成所选日期按钮',
    );
    check(
      afterRecord.stored.length === 1 &&
        storedRecord.activity === '写周报（临时补充）' &&
        storedRecord.durationMinutes === 75 &&
        storedRecord.startTime === `${customRecordDate.value}T09:30` &&
        storedRecord.endTime === `${customRecordDate.value}T10:45`,
      '记录写入时使用用户调整后的年月日、时分与时长',
    );

    await evaluate(`(() => {
      const activity = document.querySelector('#activity');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(activity, '写周报（临时补充）');
      activity.dispatchEvent(new Event('input', { bubbles: true }));
      activity.dispatchEvent(new Event('change', { bubbles: true }));
      const detail = document.querySelector('#detail');
      const detailSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      detailSetter.call(detail, '删除前的当前具体做法');
      detail.dispatchEvent(new Event('input', { bubbles: true }));
      detail.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const dialogCountBeforeHabitDelete = dialogs.length;
    await longPressHabit('写周报');
    await evaluate(`[...document.querySelectorAll('.habit-sheet button')]
      .find((button) => button.textContent?.trim() === '删除').click()`);
    await waitFor(
      "document.querySelector('.habit-sheet h2')?.textContent?.trim() === '删除常做事项？'",
      '未进入删除常做事项确认状态',
    );
    const deletePrompt = await evaluate(`({
      copy: document.querySelector('.habit-sheet__copy')?.textContent?.replace(/\\s+/g, ' ').trim(),
      confirm: [...document.querySelectorAll('.habit-sheet button')]
        .some((button) => button.textContent?.trim() === '确认删除'),
    })`);
    await evaluate(`[...document.querySelectorAll('.habit-sheet button')]
      .find((button) => button.textContent?.trim() === '取消').click()`);
    await delay(40);
    const afterDeleteCancel = await evaluate(`({
      title: document.querySelector('.habit-sheet h2')?.textContent?.trim(),
      stored: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]').length,
    })`);
    check(
      deletePrompt.copy?.includes('确定删除“写周报”吗？已有记录不会受影响。') &&
        deletePrompt.confirm &&
        afterDeleteCancel.title === '写周报' &&
        afterDeleteCancel.stored === 2 &&
        dialogs.length === dialogCountBeforeHabitDelete,
      '删除常做事项需在弹层内二次确认，取消后不会删除或触发浏览器对话框',
    );

    await evaluate(`[...document.querySelectorAll('.habit-sheet button')]
      .find((button) => button.textContent?.trim() === '删除').click()`);
    await waitFor(
      "document.querySelector('.habit-sheet h2')?.textContent?.trim() === '删除常做事项？'",
      '未再次进入删除确认状态',
    );
    await evaluate(`[...document.querySelectorAll('.habit-sheet button')]
      .find((button) => button.textContent?.trim() === '确认删除').click()`);
    await waitFor("!document.querySelector('.habit-sheet')", '确认删除后弹层未关闭');
    const afterHabitDelete = await evaluate(`({
      habits: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]').map((item) => item.name),
      records: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]'),
      activity: document.querySelector('#activity')?.value,
      detail: document.querySelector('#detail')?.value,
      focusedClass: document.activeElement?.className,
    })`);
    check(
      !afterHabitDelete.habits.includes('写周报') &&
        afterHabitDelete.activity === '写周报（临时补充）' &&
        afterHabitDelete.detail === '删除前的当前具体做法' &&
        String(afterHabitDelete.focusedClass).includes('habit-add'),
      '确认删除后只移除常做事项，当前事项与具体做法保留且焦点回到加号按钮',
    );
    check(
      afterHabitDelete.records[0]?.activity === '写周报（临时补充）',
      '删除常做事项不会破坏已有记录',
    );

    await evaluate("location.hash = '#/summary'");
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日总结'",
      '未进入总结页',
    );

    async function openRecordTransfer() {
      await evaluate(
        "document.querySelector('.record-transfer-dialog__close')?.click()",
      );
      await delay(30);
      await evaluate(
        "document.querySelector('.record-transfer-trigger').click()",
      );
      await waitFor(
        "Boolean(document.querySelector('.record-transfer-dialog'))",
        '导入与导出弹窗未打开',
      );
      await delay(30);
    }

    const summaryShell = await evaluate(`({
      headingHidden: document.querySelector('.page-panel[data-active="true"] h1')?.classList.contains('sr-only'),
      pageHeadingRemoved: !document.querySelector('.page-heading'),
      oldTransferBarRemoved: !document.querySelector('.export-bar') &&
        !document.querySelector('.export-actions'),
      recordPageAbsent: !document.querySelector('.records-page'),
      triggerText: document.querySelector('.record-transfer-trigger')?.textContent?.trim(),
    })`);
    check(
      summaryShell.headingHidden &&
        summaryShell.pageHeadingRemoved &&
        summaryShell.oldTransferBarRemoved &&
        summaryShell.recordPageAbsent &&
        summaryShell.triggerText === '导入与导出',
      '记录页不再挂载，总结页保留顶部统一导入导出入口',
    );

    await openRecordTransfer();
    const transferDialogLayout = await evaluate(`(() => {
      const dialog = document.querySelector('.record-transfer-dialog');
      const bounds = dialog?.getBoundingClientRect();
      const sections = [...document.querySelectorAll('.record-transfer-section')];
      const formatButtons = [...document.querySelectorAll('.record-transfer-format')];
      const formatBounds = formatButtons.map((button) => button.getBoundingClientRect());
      const importButton = document.querySelector('.record-import-button');
      const importInput = document.querySelector('.record-import-input');
      return {
        role: dialog?.getAttribute('role'),
        modal: dialog?.getAttribute('aria-modal'),
        accessibleName: dialog?.getAttribute('aria-label'),
        headingCount: dialog?.querySelectorAll('h2, h3').length,
        importBorderWidth: sections[1] ? getComputedStyle(sections[1]).borderTopWidth : '',
        formatLabels: formatButtons.map((button) => button.textContent?.trim()),
        importLabel: importButton?.textContent?.trim(),
        importPrimary: importButton?.classList.contains('button--primary'),
        importAccept: importInput?.getAttribute('accept'),
        centered: Boolean(bounds) &&
          Math.abs((bounds.left + bounds.right) / 2 - window.innerWidth / 2) <= 1 &&
          Math.abs((bounds.top + bounds.bottom) / 2 - window.innerHeight / 2) <= 1,
        contained: Boolean(bounds) &&
          bounds.left >= 0 &&
          bounds.right <= window.innerWidth &&
          bounds.top >= 0 &&
          bounds.bottom <= window.innerHeight,
        formatsGrid: formatBounds.length === 4 &&
          Math.abs(formatBounds[0].top - formatBounds[1].top) <= 1 &&
          Math.abs(formatBounds[2].top - formatBounds[3].top) <= 1 &&
          formatBounds[2].top > formatBounds[0].top,
        importBelowFormats: Boolean(bounds && importButton) &&
          Math.max(...formatBounds.map((box) => box.bottom)) <
            sections[1]?.getBoundingClientRect().top,
        rootInert: document.getElementById('root')?.inert === true,
        firstFocus: document.activeElement?.textContent?.trim(),
      };
    })()`);
    check(
      transferDialogLayout.role === 'dialog' &&
        transferDialogLayout.modal === 'true' &&
        transferDialogLayout.accessibleName === '导入与导出' &&
        transferDialogLayout.headingCount === 0 &&
        transferDialogLayout.importBorderWidth === '0px' &&
        JSON.stringify(transferDialogLayout.formatLabels) ===
          JSON.stringify(['Markdown', 'Text', 'HTML', 'JSON']) &&
        transferDialogLayout.importLabel === '导入数据' &&
        transferDialogLayout.importPrimary &&
        ['.json', '.md', '.markdown', '.txt', '.html', '.htm'].every(
          (extension) =>
            transferDialogLayout.importAccept?.includes(extension),
        ) &&
        transferDialogLayout.centered &&
        transferDialogLayout.contained &&
        transferDialogLayout.formatsGrid &&
        transferDialogLayout.importBelowFormats &&
        transferDialogLayout.rootInert &&
        transferDialogLayout.firstFocus === 'Markdown',
      '居中弹窗只保留四种输出按钮、导入按钮和关闭键并锁定背景',
    );

    const focusTrap = await evaluate(`(() => {
      const dialog = document.querySelector('.record-transfer-dialog');
      const buttons = [...dialog.querySelectorAll('button:not(:disabled)')];
      const first = buttons[0];
      const last = buttons.at(-1);
      last.focus();
      last.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      }));
      const forward = document.activeElement === first;
      first.focus();
      first.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }));
      return {
        forward,
        backward: document.activeElement === last,
        firstText: first.textContent?.trim(),
        lastText: last.textContent?.trim(),
      };
    })()`);
    check(
      focusTrap.forward &&
        focusTrap.backward &&
        focusTrap.firstText === '×' &&
        focusTrap.lastText === '导入数据',
      '弹窗焦点在关闭、格式和导入按钮之间循环',
    );

    const escClose = await evaluate(`(() => new Promise((resolve) => {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }));
      setTimeout(() => resolve({
        closed: !document.querySelector('.record-transfer-dialog'),
        focused: document.activeElement?.classList.contains('record-transfer-trigger'),
        rootActive: document.getElementById('root')?.inert === false,
      }), 30);
    }))()`);
    await openRecordTransfer();
    const buttonClose = await evaluate(`(() => new Promise((resolve) => {
      document.querySelector('.record-transfer-dialog__close').click();
      setTimeout(() => resolve({
        closed: !document.querySelector('.record-transfer-dialog'),
        focused: document.activeElement?.classList.contains('record-transfer-trigger'),
      }), 30);
    }))()`);
    await openRecordTransfer();
    const backdropClose = await evaluate(`(() => new Promise((resolve) => {
      document.querySelector('.record-transfer-backdrop').click();
      setTimeout(() => resolve({
        closed: !document.querySelector('.record-transfer-dialog'),
        focused: document.activeElement?.classList.contains('record-transfer-trigger'),
      }), 30);
    }))()`);
    check(
      escClose.closed &&
        escClose.focused &&
        escClose.rootActive &&
        buttonClose.closed &&
        buttonClose.focused &&
        backdropClose.closed &&
        backdropClose.focused,
      'Esc、关闭按钮和遮罩均可关闭弹窗并将焦点还给入口按钮',
    );

    await evaluate("document.querySelector('.summary-page .daily-toggle')?.click()");
    await delay(40);
    const recordView = await evaluate(`({
      date: document.querySelector('.summary-page .daily-panel__date')?.textContent?.trim(),
      time: document.querySelector('.summary-page .daily-table__record-row .daily-table__time-range')?.textContent?.trim(),
      activity: document.querySelector('.summary-page .daily-table__record-row .daily-table__activity')?.textContent?.trim(),
      duration: document.querySelector('.summary-page .daily-table__record-row .daily-table__duration--record')?.textContent?.trim(),
      detail: document.querySelector('.summary-page .daily-table__record-row .daily-table__detail')?.textContent?.trim(),
      interactive: document.querySelector('.summary-page .daily-table__record-row')?.classList.contains('is-interactive'),
    })`);
    check(
      recordView.date === expectedRecordDate,
      '总结表显示记录保存时自动补上的中文年月日',
    );
    check(recordView.time === '09:30-10:45', '总结表使用 24 小时制显示起止时间');
    check(
      recordView.activity === '写周报（临时补充）' &&
        recordView.duration === '1小时15分钟' &&
        recordView.detail === '<script>alert(1)</script>\n第二行 & "引用"' &&
        recordView.interactive,
      '总结表正确显示可点击的事项、时长与多行具体做法',
    );

    const exportRun = await evaluate(`(async () => {
      const originalCreate = URL.createObjectURL;
      const originalRevoke = URL.revokeObjectURL;
      const originalClick = HTMLAnchorElement.prototype.click;
      let lastBlob;
      let lastDownload;
      URL.createObjectURL = (blob) => {
        lastBlob = blob;
        return 'blob:timebook-test';
      };
      URL.revokeObjectURL = () => {};
      HTMLAnchorElement.prototype.click = function click() {
        lastDownload = { download: this.download, href: this.href };
      };
      const output = {};
      const trigger = document.querySelector('.record-transfer-trigger');
      const formats = [
        { format: 'md', label: 'Markdown' },
        { format: 'txt', label: 'Text' },
        { format: 'html', label: 'HTML' },
        { format: 'json', label: 'JSON' },
      ];
      const closedAfterEach = [];
      const focusReturned = [];
      for (const item of formats) {
        trigger.click();
        await new Promise((resolve) => setTimeout(resolve, 30));
        const button = document.querySelector(
          \`.record-transfer-format[data-export-format="\${item.format}"]\`,
        );
        lastBlob = undefined;
        lastDownload = undefined;
        button.click();
        output[item.label] = {
          filename: lastDownload?.download,
          content: await lastBlob.text(),
        };
        await new Promise((resolve) => setTimeout(resolve, 30));
        closedAfterEach.push(!document.querySelector('.record-transfer-dialog'));
        focusReturned.push(document.activeElement === trigger);
      }
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      HTMLAnchorElement.prototype.click = originalClick;
      return { output, closedAfterEach, focusReturned };
    })()`);
    const exports = exportRun.output;
    check(
      exportRun.closedAfterEach.every(Boolean) &&
        exportRun.focusReturned.every(Boolean),
      '每次导出成功后弹窗自动关闭并把焦点还给入口按钮',
    );
    check(
      /^timebook-summary-\d{4}-\d{2}-\d{2}\.md$/.test(
        exports.Markdown.filename,
      ) &&
        exports.Markdown.content.includes('### 实际记录') &&
        exports.Markdown.content.includes('1小时15分钟'),
      'Markdown 按日导出计划和实际记录表',
    );
    check(
      /^timebook-summary-\d{4}-\d{2}-\d{2}\.txt$/.test(exports.Text.filename) &&
        exports.Text.content.includes('计划事项') &&
        exports.Text.content.includes('实际记录'),
      'Text 按日导出计划区和实际记录区',
    );
    check(
      /^timebook-summary-\d{4}-\d{2}-\d{2}\.html$/.test(
        exports.HTML.filename,
      ) &&
        exports.HTML.content.startsWith('<!doctype html>') &&
        exports.HTML.content.includes('<meta charset="UTF-8">') &&
        exports.HTML.content.includes('<style>') &&
        exports.HTML.content.includes('--bg: #fbf8f3') &&
        exports.HTML.content.includes('--accent: #a65a3a') &&
        exports.HTML.content.includes('summary-table--plan') &&
        exports.HTML.content.includes('summary-table--record'),
      'HTML 导出为含 UTF-8、暖色主题内联 CSS 的完整独立文档',
    );
    const parsedBackup = JSON.parse(exports.JSON.content);
    check(
      /^timebook-daily-summaries-\d{4}-\d{2}-\d{2}\.json$/.test(
        exports.JSON.filename,
      ) &&
        parsedBackup.schema === 'timebook.daily-summaries' &&
        parsedBackup.version === 1 &&
        !Number.isNaN(Date.parse(parsedBackup.exportedAt)) &&
        parsedBackup.days.length === 1 &&
        parsedBackup.days[0].date === customRecordDate.value &&
        parsedBackup.days[0].plan === null &&
        parsedBackup.days[0].records.length === 1 &&
        parsedBackup.days[0].records[0].activity === '写周报（临时补充）' &&
        parsedBackup.days[0].records[0].detail ===
          '<script>alert(1)</script>\n第二行 & "引用"' &&
        parsedBackup.days[0].records[0].durationMinutes === 75,
      'JSON 以每日总结表保存计划和完整记录字段',
    );
    const parsedHtml = await evaluate(`(() => {
      const doc = new DOMParser().parseFromString(${JSON.stringify(
        exports.HTML.content,
      )}, 'text/html');
      const row = doc.querySelector('.summary-table--record tr[data-entry-row]');
      const detail = row?.querySelector('p');
      return {
        activity: row?.querySelector('strong')?.textContent,
        duration: row?.querySelector('.duration')?.textContent,
        detailText: detail?.textContent,
        rawScriptPresent: detail?.innerHTML.includes('<script>'),
        scriptCount: doc.querySelectorAll('.summary-table script').length,
        brCount: detail?.querySelectorAll('br').length,
      };
    })()`);
    check(
      parsedHtml.activity === '写周报（临时补充）' &&
        parsedHtml.duration === '1小时15分钟' &&
        parsedHtml.detailText ===
          '<script>alert(1)</script>第二行 & "引用"' &&
        !parsedHtml.rawScriptPresent &&
        parsedHtml.scriptCount === 0 &&
        parsedHtml.brCount === 1,
      'HTML 导出内容正确转义用户输入且不执行注入脚本',
    );

    const baselineStoredRecords = await evaluate(
      "JSON.parse(localStorage.getItem('timebook.records.v1') || '[]')",
    );

    async function setStoredRecords(records) {
      await evaluate(
        `localStorage.setItem('timebook.records.v1', ${JSON.stringify(
          JSON.stringify(records),
        )})`,
      );
      await evaluate("location.hash = '#/summary'");
      await reload();
      await waitFor(
        "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日总结'",
        '重置记录后未返回总结页',
      );
    }

    async function importRecordsFile(
      name,
      content,
      mimeType = 'application/octet-stream',
    ) {
      await waitFor(
        "!document.querySelector('.toast')",
        '上一条操作提示尚未消失',
        60,
      );
      await openRecordTransfer();
      await evaluate(`(() => {
        const transfer = new DataTransfer();
        transfer.items.add(
          new File(
            [${JSON.stringify(content)}],
            ${JSON.stringify(name)},
            { type: ${JSON.stringify(mimeType)} },
          ),
        );
        const input = document.querySelector('.record-import-input');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(
        "Boolean(document.querySelector('.toast')) && !document.querySelector('.record-import-button')?.disabled",
        '导入操作未完成',
        60,
      );
      await delay(40);
      return evaluate(
        "document.querySelector('.toast')?.textContent?.trim() ?? ''",
      );
    }

    const importCases = [
      {
        key: 'json',
        name: 'timebook-daily-summaries.json',
        content: exports.JSON.content,
        mimeType: 'application/json',
      },
      {
        key: 'markdown',
        name: 'timebook-summary.md',
        content: exports.Markdown.content,
        mimeType: 'text/markdown',
      },
      {
        key: 'text',
        name: 'timebook-summary.txt',
        content: exports.Text.content,
        mimeType: 'text/plain',
      },
      {
        key: 'html',
        name: 'timebook-summary.html',
        content: exports.HTML.content,
        mimeType: 'text/html',
      },
    ];

    for (const importCase of importCases) {
      await setStoredRecords([]);
      const importMessage = await importRecordsFile(
        importCase.name,
        importCase.content,
        importCase.mimeType,
      );
      await evaluate("document.querySelector('.summary-page .daily-toggle')?.click()");
      await delay(30);
      const importedState = await evaluate(`({
        stored: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]'),
        summaryRows: document.querySelectorAll('.summary-page .daily-table__record-row').length,
        activity: document.querySelector('.summary-page .daily-table__record-row .daily-table__activity')?.textContent?.trim(),
        detail: document.querySelector('.summary-page .daily-table__record-row .daily-table__detail')?.textContent,
        dialogClosed: !document.querySelector('.record-transfer-dialog'),
      })`);
      const importedRecord = importedState.stored[0];
      check(
        importMessage === '已导入 1 份日表，0项计划、1条记录' &&
          importedState.dialogClosed &&
          importedState.summaryRows === 1 &&
          importedState.activity === '写周报（临时补充）' &&
          importedState.detail ===
            '<script>alert(1)</script>\n第二行 & "引用"' &&
          importedRecord?.startTime ===
            baselineStoredRecords[0]?.startTime &&
          importedRecord?.endTime ===
            baselineStoredRecords[0]?.endTime &&
          importedRecord?.activity === '写周报（临时补充）' &&
          importedRecord?.detail ===
            '<script>alert(1)</script>\n第二行 & "引用"' &&
          importedRecord?.durationMinutes === 75 &&
          (importCase.key === 'json'
            ? importedRecord?.id === baselineStoredRecords[0]?.id &&
              importedRecord?.createdAt ===
                baselineStoredRecords[0]?.createdAt
            : String(importedRecord?.id).startsWith('import-') &&
              importedRecord?.createdAt === importedRecord?.startTime),
        `${importCase.key} 文件可完整导入日期、时间、事项与多行具体做法`,
      );

      if (importCase.key === 'json') {
        const importedSummary = await evaluate(`({
          dates: [...document.querySelectorAll('.summary-page .daily-toggle__date')]
            .map((node) => node.textContent?.trim()),
          metas: [...document.querySelectorAll('.summary-page .daily-toggle__meta')]
            .map((node) => node.textContent?.trim()),
          activity: document.querySelector('.summary-page .daily-table__activity')?.textContent?.trim(),
          detail: document.querySelector('.summary-page .daily-table__detail')?.textContent,
        })`);
        check(
          JSON.stringify(importedSummary.dates) ===
            JSON.stringify([expectedRecordDate]) &&
            JSON.stringify(importedSummary.metas) ===
              JSON.stringify(['1条记录']) &&
            importedSummary.activity === '写周报（临时补充）' &&
            importedSummary.detail ===
              '<script>alert(1)</script>\n第二行 & "引用"',
          '导入的记录自动进入每日总结并保持日期分组与内容正确',
        );
      }

      const duplicateMessage = await importRecordsFile(
        importCase.name,
        importCase.content,
        importCase.mimeType,
      );
      const duplicateState = await evaluate(`({
        count: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]').length,
        dialogClosed: !document.querySelector('.record-transfer-dialog'),
      })`);
      check(
        duplicateMessage === '未导入新数据，跳过 1 条重复记录' &&
          duplicateState.count === 1 &&
          duplicateState.dialogClosed,
        `${importCase.key} 文件重复导入时自动去重`,
      );
    }

    const mergeRecord = {
      id: baselineStoredRecords[0]?.id,
      startTime: '2026-12-20T08:00',
      endTime: '2026-12-20T08:30',
      activity: '导入的新事项',
      detail: '来自备份\n第二行',
      durationMinutes: 30,
      createdAt: '2026-12-20T08:31:00.000Z',
    };
    const mergeBackup = JSON.stringify(
      {
        schema: 'timebook.records',
        version: 1,
        exportedAt: '2026-12-25T00:00:00.000Z',
        records: [baselineStoredRecords[0], mergeRecord],
      },
      null,
      2,
    );
    await setStoredRecords(baselineStoredRecords);
    const mergeMessage = await importRecordsFile(
      'merge.json',
      mergeBackup,
      'application/json',
    );
    const mergedState = await evaluate(`({
      stored: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]'),
      dialogClosed: !document.querySelector('.record-transfer-dialog'),
    })`);
    check(
      mergeMessage === '已导入 2 份日表，0项计划、1条记录，跳过 1 条重复记录' &&
        mergedState.dialogClosed &&
        mergedState.stored.length === 2 &&
        mergedState.stored[0]?.id === baselineStoredRecords[0]?.id &&
        String(mergedState.stored[1]?.id).startsWith('import-') &&
        mergedState.stored[1]?.id !== mergedState.stored[0]?.id &&
        mergedState.stored[1]?.activity === '导入的新事项',
      '导入 JSON 备份时保留当前记录，只为 ID 冲突的新记录生成新 ID',
    );

    await setStoredRecords([]);
    const partiallyInvalidMarkdown = `# 计时本记录

导出时间：2026年12月25日 00:00
记录数量：2

## 1. ${expectedRecordDate} 09:30-10:45

- 事项：写周报（临时补充）
- 时长：1小时15分钟
- 具体做法：

  <script>alert(1)</script>
  第二行 & "引用"

## 2. 日期无效 10:00-11:00

- 事项：无效事项
- 时长：30分钟
- 具体做法：

  （未填写）
`;
    const partialMessage = await importRecordsFile(
      'partially-invalid.md',
      partiallyInvalidMarkdown,
      'text/markdown',
    );
    const partialState = await evaluate(`({
      count: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]').length,
      activity: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]')[0]?.activity,
      dialogClosed: !document.querySelector('.record-transfer-dialog'),
    })`);
    check(
      partialMessage === '已导入 1 份日表，0项计划、1条记录，跳过 1 项无效' &&
        partialState.count === 1 &&
        partialState.activity === '写周报（临时补充）' &&
        partialState.dialogClosed,
      '旧文字文件中的有效记录可导入，无效记录单独计数',
    );

    await setStoredRecords(baselineStoredRecords);
    const invalidJsonMessage = await importRecordsFile(
      'broken.json',
      '{"schema":',
      'application/json',
    );
    const invalidJsonState = await evaluate(`({
      count: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]').length,
      dialogOpen: Boolean(document.querySelector('.record-transfer-dialog')),
    })`);
    check(
      invalidJsonMessage === 'JSON 备份文件格式无效' &&
        invalidJsonState.count === 1 &&
        invalidJsonState.dialogOpen,
      '损坏的 JSON 备份不会修改现有记录',
    );

    const unsupportedMessage = await importRecordsFile(
      'unknown.csv',
      '这不是计时本文件',
      'text/plain',
    );
    const unsupportedState = await evaluate(`({
      count: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]').length,
      dialogOpen: Boolean(document.querySelector('.record-transfer-dialog')),
    })`);
    check(
      unsupportedMessage === '不支持此文件格式' &&
        unsupportedState.count === 1 &&
        unsupportedState.dialogOpen,
      '未知文件格式会被拒绝且不修改现有记录',
    );

    const storageRecord = {
      ...mergeRecord,
      id: 'storage-failure-record',
      startTime: '2026-12-19T08:00',
      endTime: '2026-12-19T08:30',
      createdAt: '2026-12-19T08:31:00.000Z',
    };
    const storageBackup = JSON.stringify({
      schema: 'timebook.records',
      version: 1,
      exportedAt: '2026-12-25T00:00:00.000Z',
      records: [storageRecord],
    });
    await evaluate(`(() => {
      window.__timebookOriginalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function setItem(key, value) {
        if (key === 'timebook.records.v1') {
          throw new DOMException('blocked', 'QuotaExceededError');
        }
        return window.__timebookOriginalSetItem.call(this, key, value);
      };
    })()`);
    const storageFailureMessage = await importRecordsFile(
      'storage-full.json',
      storageBackup,
      'application/json',
    );
    const storageFailureState = await evaluate(`(() => {
      const state = {
        stored: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]').length,
        dialogOpen: Boolean(document.querySelector('.record-transfer-dialog')),
      };
      Storage.prototype.setItem = window.__timebookOriginalSetItem;
      delete window.__timebookOriginalSetItem;
      return state;
    })()`);
    check(
      storageFailureMessage ===
        '导入失败，浏览器存储空间不可用或已满' &&
        storageFailureState.stored === 1 &&
        storageFailureState.dialogOpen,
      '浏览器存储失败时不会声称导入成功或修改当前列表',
    );

    await evaluate(
      `localStorage.setItem('timebook.records.v1', ${JSON.stringify(
        JSON.stringify(baselineStoredRecords),
      )})`,
    );

    await reload();
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日总结'",
      '刷新后未返回总结页',
    );
    await evaluate("document.querySelector('.summary-page .daily-toggle')?.click()");
    await delay(30);
    const persisted = await evaluate(`({
      rows: document.querySelectorAll('.summary-page .daily-table__record-row').length,
      activity: document.querySelector('.summary-page .daily-table__record-row .daily-table__activity')?.textContent?.trim(),
      habits: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]').map((item) => item.name),
      habitDetails: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]').map((item) => item.detail),
    })`);
    check(
      persisted.rows === 1 &&
        persisted.activity === '写周报（临时补充）' &&
        JSON.stringify(persisted.habits) === JSON.stringify(['阅读资料']) &&
        JSON.stringify(persisted.habitDetails) === JSON.stringify(['']),
      '刷新页面后记录与常做事项仍从 localStorage 恢复',
    );

    await evaluate("document.querySelector('.summary-page .daily-table__record-row.is-interactive')?.click()");
    await waitFor(
      "Boolean(document.querySelector('.habit-sheet[aria-label=\"编辑记录事项\"]'))",
      '点击总结中的记录后未打开编辑弹层',
    );
    await evaluate(`[...document.querySelectorAll('.habit-sheet button')]
      .find((button) => button.textContent?.trim() === '删除').click()`);
    await waitFor(
      "Boolean(document.querySelector('.confirm-dialog'))",
      '总结记录删除前未显示确认弹窗',
    );
    await evaluate("document.querySelector('.confirm-dialog__confirm').click()");
    await waitFor(
      "!document.querySelector('.habit-sheet')",
      '确认删除后总结编辑弹窗未关闭',
    );
    const afterRecordDelete = await evaluate(`({
      stored: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]').length,
      summaryButtons: document.querySelectorAll('.summary-page .daily-toggle').length,
      summaryEmpty: document.querySelector('.summary-page .summary-scroll-box .empty-state p')?.textContent?.trim(),
      sheetClosed: !document.querySelector('.habit-sheet'),
    })`);
    check(
      afterRecordDelete.sheetClosed &&
        afterRecordDelete.stored === 0 &&
        afterRecordDelete.summaryButtons === 0 &&
        afterRecordDelete.summaryEmpty === '还没有计划或记录',
      '在总结中确认删除记录后日期表和空状态同步更新',
    );

    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    const mobileRoutes = [
      { hash: '#/', name: 'timer' },
      { hash: '#/plans', name: 'plans' },
      { hash: '#/summary', name: 'summary' },
      { hash: '#/actual', name: 'actual' },
    ];
    for (const route of mobileRoutes) {
      await evaluate(`location.hash = ${JSON.stringify(route.hash)}`);
      await delay(340);
      const mobileLayout = await evaluate(`(() => {
        const dateInputs = [...document.querySelectorAll('.timer-page input[type="time"]')];
        const nav = document.querySelector('.site-nav');
        const brand = document.querySelector('.brand');
        const transferTrigger = document.querySelector('.record-transfer-trigger');
        const navBounds = nav?.getBoundingClientRect();
        const brandBounds = brand?.getBoundingClientRect();
        const transferBounds = transferTrigger?.getBoundingClientRect();
        const page = document.querySelector('.page');
        const activePanel = document.querySelector('.page-panel[data-active="true"]');
        const pageBounds = page?.getBoundingClientRect();
        const activePanelBounds = activePanel?.getBoundingClientRect();
        return {
          viewport: window.innerWidth,
          pageWidth: document.documentElement.scrollWidth,
          headingVisible: Boolean(document.querySelector('.page-panel[data-active="true"] h1')?.offsetHeight),
          navFixedAtBottom: nav ? getComputedStyle(nav).position === 'fixed' : false,
          navAtViewportBottom: Boolean(navBounds) && Math.abs(window.innerHeight - navBounds.bottom) <= 1,
          brandCentered: Boolean(brandBounds) &&
            Math.abs((brandBounds.left + brandBounds.right) / 2 - window.innerWidth / 2) <= 1,
          transferVisible: Boolean(transferTrigger?.offsetWidth && transferTrigger?.offsetHeight),
          transferAtRight: Boolean(transferBounds) &&
            Math.abs(window.innerWidth - transferBounds.right - 12) <= 1,
          transferSeparated: Boolean(brandBounds && transferBounds) &&
            brandBounds.right + 4 <= transferBounds.left,
          activePanelAligned: Boolean(pageBounds && activePanelBounds) &&
            Math.abs(activePanelBounds.left - pageBounds.left) <= 1 &&
            Math.abs(activePanelBounds.width - pageBounds.width) <= 1,
          dateInputsContained: dateInputs.every((input) => {
            const inputBounds = input.getBoundingClientRect();
            const fieldBounds = input.closest('.field').getBoundingClientRect();
            return inputBounds.left >= fieldBounds.left - 1 && inputBounds.right <= fieldBounds.right + 1;
          }),
          dateInputsShareRow: dateInputs.length < 2 ||
            Math.abs(dateInputs[0].getBoundingClientRect().top - dateInputs[1].getBoundingClientRect().top) <= 1,
          dateInputsSizedAndCentered: dateInputs.every((input) => {
            const style = getComputedStyle(input);
            const fontSize = parseFloat(style.fontSize);
            const letterSpacing = parseFloat(style.letterSpacing);
            return fontSize >= 24 &&
              fontSize >= input.clientHeight * 0.48 &&
              input.getBoundingClientRect().height <= 48 &&
              letterSpacing > 0 &&
              letterSpacing <= 0.6 &&
              style.fontStretch === '110%' &&
              style.fontVariantNumeric === 'tabular-nums' &&
              style.textAlign === 'center' &&
              style.alignItems === 'center' &&
              style.justifyContent === 'center' &&
              input.scrollWidth <= input.clientWidth + 1;
          }),
          planTimesCompactAndCentered: [...document.querySelectorAll(
            '.plan-page .plan-row__fields input[type="time"]',
          )].every((input) => {
            const style = getComputedStyle(input);
            const editStyle = getComputedStyle(
              input,
              '::-webkit-datetime-edit',
            );
            const fontSize = Number.parseFloat(style.fontSize);
            return fontSize >= 17 &&
              fontSize <= 20 &&
              style.fontWeight === '520' &&
              style.fontStretch === '110%' &&
              style.fontVariantNumeric === 'tabular-nums' &&
              style.textAlign === 'center' &&
              style.alignItems === 'center' &&
              style.justifyContent === 'center' &&
              editStyle.display === 'flex' &&
              editStyle.alignItems === 'center' &&
              editStyle.justifyContent === 'center';
          }),
          habitPicksCompactAndMuted: (() => {
            const activityInput = document.querySelector('#activity');
            if (!activityInput) return true;
            const inputStyle = getComputedStyle(activityInput);
            return [...document.querySelectorAll('.timer-page .habit-pick')].every((button) => {
              const buttonStyle = getComputedStyle(button);
              return button.getBoundingClientRect().height <= 34 &&
                parseFloat(buttonStyle.fontSize) <= 12.5 &&
                buttonStyle.backgroundColor !== inputStyle.backgroundColor &&
                buttonStyle.color !== inputStyle.color &&
                buttonStyle.userSelect === 'none';
            });
          })(),
        };
      })()`);
      check(
        mobileLayout.headingVisible &&
          mobileLayout.pageWidth <= mobileLayout.viewport &&
          mobileLayout.navFixedAtBottom &&
          mobileLayout.navAtViewportBottom &&
          mobileLayout.brandCentered &&
          mobileLayout.transferVisible &&
          mobileLayout.transferAtRight &&
          mobileLayout.transferSeparated &&
          mobileLayout.activePanelAligned &&
          mobileLayout.dateInputsContained &&
          mobileLayout.dateInputsShareRow &&
          mobileLayout.dateInputsSizedAndCentered &&
          mobileLayout.planTimesCompactAndCentered &&
          mobileLayout.habitPicksCompactAndMuted,
        `390px 移动端底栏固定、品牌居中且内容正常（${route.hash}）`,
      );

      if (process.env.E2E_SCREENSHOT_DIR) {
        mkdirSync(process.env.E2E_SCREENSHOT_DIR, { recursive: true });
        const screenshot = await page.send('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: false,
        });
        writeFileSync(
          path.join(
            process.env.E2E_SCREENSHOT_DIR,
            `timebook-mobile-${route.name}.png`,
          ),
          Buffer.from(screenshot.data, 'base64'),
        );
      }
    }

    async function swipe(deltaX, deltaY = 0, targetSelector = '.page') {
      const observed = await evaluate(`(() => {
        const surface = document.querySelector(${JSON.stringify(targetSelector)});
        const track = document.querySelector('.page-track');
        const startX = 320;
        const startY = 300;
        const init = (x, y, buttons) => ({
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId: 17,
          pointerType: 'touch',
          isPrimary: true,
          clientX: x,
          clientY: y,
          button: 0,
          buttons,
        });
        surface.dispatchEvent(new PointerEvent('pointerdown', init(startX, startY, 1)));
        surface.dispatchEvent(new PointerEvent(
          'pointermove',
          init(startX + ${deltaX / 2}, startY + ${deltaY / 2}, 1),
        ));
        surface.dispatchEvent(new PointerEvent(
          'pointermove',
          init(startX + ${deltaX}, startY + ${deltaY}, 1),
        ));
        const observed = {
          dragging: track?.classList.contains('is-dragging') ?? false,
          transform: track?.style.transform ?? '',
          hash: location.hash,
          viewport: window.innerWidth,
          panelLefts: [...document.querySelectorAll('.page-panel')]
            .map((panel) => panel.getBoundingClientRect().left),
        };
        surface.dispatchEvent(new PointerEvent(
          'pointerup',
          init(startX + ${deltaX}, startY + ${deltaY}, 0),
        ));
        return observed;
      })()`);
      await delay(340);
      return observed;
    }

    await evaluate("location.hash = '#/summary'");
    await delay(340);
    const summaryToPlans = await swipe(120);
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日计划'",
      '每日总结页手指从左往右滑未返回计划页',
    );
    check(
      summaryToPlans.dragging &&
        Math.abs(summaryToPlans.panelLefts[2] - 120) <= 2 &&
        Math.abs(summaryToPlans.panelLefts[1] + summaryToPlans.viewport - 120) <= 2 &&
        summaryToPlans.hash === '#/summary',
      '每日总结页手指从左往右滑时，计划页从左侧跟手进入',
    );
    check(
      (await evaluate('location.hash')) === '#/plans',
      '松手后从每日总结页返回到计划页',
    );

    const plansToTimer = await swipe(120);
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '时间记录'",
      '计划页手指从左往右滑未返回事项页',
    );
    check(
      plansToTimer.dragging &&
        Math.abs(plansToTimer.panelLefts[1] - 120) <= 2 &&
        Math.abs(plansToTimer.panelLefts[0] + plansToTimer.viewport - 120) <= 2 &&
        plansToTimer.hash === '#/plans',
      '计划页手指从左往右滑时，当前页跟手右移且事项页从左侧进入',
    );
    check(
      (await evaluate('location.hash')) === '#/',
      '松手后从计划页返回到事项页',
    );

    const timerLeftToRightBoundary = await swipe(120);
    check(
      (await evaluate('location.hash')) === '#/' &&
        timerLeftToRightBoundary.dragging,
      '计时页继续从左往右滑有阻尼并回弹，不会越界',
    );

    const shortTimerToPlans = await swipe(-50);
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日计划'",
      '事项页短距离快速从右往左滑未进入计划页',
    );
    check(
      shortTimerToPlans.dragging &&
        Math.abs(shortTimerToPlans.panelLefts[0] + 50) <= 2 &&
        Math.abs(shortTimerToPlans.panelLefts[1] - (shortTimerToPlans.viewport - 50)) <= 2 &&
        shortTimerToPlans.hash === '#/',
      '事项页手指从右往左滑时，当前页跟手左移且计划页从右侧进入',
    );
    check(
      (await evaluate('location.hash')) === '#/plans',
      '短距离快速滑动也能可靠进入计划页',
    );

    const plansToSummary = await swipe(-120);
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日总结'",
      '计划页手指从右往左滑未进入每日总结页',
    );
    check(
      plansToSummary.dragging &&
        Math.abs(plansToSummary.panelLefts[1] + 120) <= 2 &&
        Math.abs(plansToSummary.panelLefts[2] - (plansToSummary.viewport - 120)) <= 2 &&
        plansToSummary.hash === '#/plans',
      '计划页手指从右往左滑时，每日总结从右侧跟手进入',
    );
    check(
      (await evaluate('location.hash')) === '#/summary',
      '松手后从计划页进入每日总结页',
    );

    const summaryToActual = await swipe(-120);
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '实际'",
      '每日总结页手指从右往左滑未进入实际页',
    );
    check(
      summaryToActual.dragging &&
        Math.abs(summaryToActual.panelLefts[2] + 120) <= 2 &&
        Math.abs(summaryToActual.panelLefts[3] - (summaryToActual.viewport - 120)) <= 2 &&
        summaryToActual.hash === '#/summary' &&
        (await evaluate('location.hash')) === '#/actual',
      '每日总结页手指从右往左滑时实际页从右侧跟手进入',
    );

    const actualBoundary = await swipe(-120);
    check(
      (await evaluate('location.hash')) === '#/actual' &&
        actualBoundary.dragging,
      '实际页继续从右往左滑有阻尼并回弹，不会越界',
    );
    await swipe(50);
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日总结'",
      '实际页短距离快速从左往右滑未返回总结页',
    );

    const shortSummaryToPlans = await swipe(50);
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日计划'",
      '每日总结页短距离快速从左往右滑未返回计划页',
    );
    check(
      shortSummaryToPlans.dragging &&
        (await evaluate('location.hash')) === '#/plans',
      '短距离快速返回同样能够可靠触发',
    );

    const verticalGesture = await swipe(-15, -120);
    check(
      (await evaluate('location.hash')) === '#/plans' &&
        !verticalGesture.dragging,
      '主要方向为上下滚动时不会误触页面切换',
    );

    await swipe(120);
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '时间记录'",
      '计划页从左往右滑未返回事项页',
    );
    const textareaToRecords = await swipe(-90, 0, '#detail');
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日计划'",
      '从文本框开始的右向左滑动未进入计划页',
    );
    check(
      textareaToRecords.dragging &&
        textareaToRecords.hash === '#/' &&
        (await evaluate('location.hash')) === '#/plans',
      '从文本框开始的横向滑动也能跟手切换，不会出现无响应',
    );
    await swipe(120);
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '时间记录'",
      '计划页未返回事项页以测试快捷按钮滑动',
    );
    const habitToRecords = await swipe(-90, 0, '.habit-pick');
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日计划'",
      '从常做事项按钮开始的右向左滑动未进入计划页',
    );
    const noSheetAfterHabitSwipe = await evaluate("!document.querySelector('.habit-sheet')");
    check(
      habitToRecords.dragging &&
        habitToRecords.hash === '#/' &&
        (await evaluate('location.hash')) === '#/plans' &&
        noSheetAfterHabitSwipe,
      '从常做事项按钮开始的横向滑动会取消长按并正常切页，不误弹管理界面',
    );

    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 700,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await evaluate("location.hash = '#/'");
    await delay(340);
    const compactLayout = await evaluate(`(() => {
      const dateInputs = [...document.querySelectorAll('.timer-page input[type="time"]')];
      const panel = document.querySelector('.page-panel[data-active="true"]');
      const timerPage = document.querySelector('.timer-page');
      const form = document.querySelector('.form-stack');
      const brand = document.querySelector('.brand');
      const transferTrigger = document.querySelector('.record-transfer-trigger');
      const panelBounds = panel?.getBoundingClientRect();
      const formBounds = form?.getBoundingClientRect();
      const brandBounds = brand?.getBoundingClientRect();
      const transferBounds = transferTrigger?.getBoundingClientRect();
      return {
        viewport: window.innerWidth,
        pageWidth: document.documentElement.scrollWidth,
        pageScrollLocked: document.documentElement.scrollHeight <= window.innerHeight &&
          document.body.scrollHeight <= window.innerHeight,
        formFits: Boolean(panelBounds && formBounds) && formBounds.bottom <= panelBounds.bottom + 1,
        timerNeedsNoScroll: Boolean(timerPage) &&
          timerPage.scrollHeight <= timerPage.clientHeight + 1,
        transferVisible: Boolean(transferTrigger?.offsetWidth && transferTrigger?.offsetHeight),
        transferAtRight: Boolean(transferBounds) &&
          Math.abs(window.innerWidth - transferBounds.right - 12) <= 1,
        transferSeparated: Boolean(brandBounds && transferBounds) &&
          brandBounds.right + 4 <= transferBounds.left,
        contained: dateInputs.every((input) => {
          const inputBounds = input.getBoundingClientRect();
          const fieldBounds = input.closest('.field').getBoundingClientRect();
          return inputBounds.left >= fieldBounds.left - 1 && inputBounds.right <= fieldBounds.right + 1;
        }),
        sameRow: dateInputs.length === 2 &&
          Math.abs(dateInputs[0].getBoundingClientRect().top - dateInputs[1].getBoundingClientRect().top) <= 1,
        sizedAndCentered: dateInputs.every((input) => {
          const style = getComputedStyle(input);
          const fontSize = parseFloat(style.fontSize);
          return fontSize >= 21.5 &&
            fontSize >= input.clientHeight * 0.45 &&
            style.textAlign === 'center' &&
            style.alignItems === 'center' &&
            style.justifyContent === 'center' &&
            input.scrollWidth <= input.clientWidth + 1;
        }),
      };
    })()`);
    check(
      compactLayout.pageWidth <= compactLayout.viewport &&
        compactLayout.pageScrollLocked &&
        compactLayout.formFits &&
        compactLayout.timerNeedsNoScroll &&
        compactLayout.transferVisible &&
        compactLayout.transferAtRight &&
        compactLayout.transferSeparated &&
        compactLayout.contained &&
        compactLayout.sameRow &&
        compactLayout.sizedAndCentered,
      '320×700 短屏下页面不滚动且完整显示计时表单',
    );

    await openRecordTransfer();
    const compactDialog = await evaluate(`(() => {
      const dialog = document.querySelector('.record-transfer-dialog');
      const bounds = dialog?.getBoundingClientRect();
      const formats = [...document.querySelectorAll('.record-transfer-format')];
      const importButton = document.querySelector('.record-import-button');
      return {
        role: dialog?.getAttribute('role'),
        contained: Boolean(bounds) &&
          bounds.left >= 0 &&
          bounds.right <= window.innerWidth &&
          bounds.top >= 0 &&
          bounds.bottom <= window.innerHeight,
        centered: Boolean(bounds) &&
          Math.abs((bounds.left + bounds.right) / 2 - window.innerWidth / 2) <= 1 &&
          Math.abs((bounds.top + bounds.bottom) / 2 - window.innerHeight / 2) <= 1,
        formatsFit: formats.every((button) => {
          const buttonBounds = button.getBoundingClientRect();
          return buttonBounds.left >= bounds.left &&
            buttonBounds.right <= bounds.right;
        }),
        importFits: Boolean(importButton) &&
          importButton.getBoundingClientRect().left >= bounds.left &&
          importButton.getBoundingClientRect().right <= bounds.right,
        pageScrollLocked: document.documentElement.scrollHeight <= window.innerHeight &&
          document.body.scrollHeight <= window.innerHeight,
      };
    })()`);
    check(
      compactDialog.role === 'dialog' &&
        compactDialog.contained &&
        compactDialog.centered &&
        compactDialog.formatsFit &&
        compactDialog.importFits &&
        compactDialog.pageScrollLocked,
      '320×700 下导入导出弹窗居中且所有按钮完整容纳',
    );
    await evaluate(
      "document.querySelector('.record-transfer-dialog__close').click()",
    );
    await delay(30);

    await evaluate("location.hash = '#/plans'");
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日计划'",
      '未进入计划页',
    );
    await delay(60);
    const planInitial = await evaluate(`(() => {
      const page = document.querySelector('.plan-page');
      const input = page.querySelector('.current-date-control__input');
      const chosen = new Date(input.value + 'T00:00');
      chosen.setDate(chosen.getDate() - 1);
      const previousDate = [
        chosen.getFullYear(),
        String(chosen.getMonth() + 1).padStart(2, '0'),
        String(chosen.getDate()).padStart(2, '0'),
      ].join('-');
      return {
        date: input.value,
        dateLabel: page.querySelector('.current-date-control__value')?.textContent?.trim(),
        previousDate,
        rows: page.querySelectorAll('.plan-row').length,
        templateNames: [...document.querySelectorAll('.plan-page .habit-pick')]
          .map((button) => button.textContent?.trim()),
        addLabel: document.querySelector('.plan-page .habit-add')?.getAttribute('aria-label'),
        timerNames: [...document.querySelectorAll('.timer-page .habit-pick')]
          .map((button) => button.textContent?.trim()),
        pageScrollLocked: document.documentElement.scrollHeight <= window.innerHeight &&
          document.body.scrollHeight <= window.innerHeight,
      };
    })()`);
    check(
      planInitial.rows === 1 &&
        /^\d{4}-\d{2}-\d{2}$/.test(planInitial.date) &&
        planInitial.dateLabel === customRecordDate.label.replace(
          customRecordDate.label,
          (() => {
            const date = new Date(planInitial.date + 'T00:00');
            return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
          })(),
        ) &&
        planInitial.templateNames.length === 0 &&
        planInitial.addLabel === '添加常用事项' &&
        JSON.stringify(planInitial.timerNames) ===
          JSON.stringify(['阅读资料']) &&
        planInitial.pageScrollLocked,
      '计划页默认当天、初始一行且常用事项与事项页独立',
    );

    const compactPlanLayout = await evaluate(`(() => {
      const row = document.querySelector('.plan-row');
      const fields = row.querySelector('.plan-row__fields');
      const start = fields.querySelectorAll('input[type="time"]')[0];
      const end = fields.querySelectorAll('input[type="time"]')[1];
      const activity = fields.querySelector('input[type="text"]');
      const detail = row.querySelector('.plan-row__detail');
      const group = row.closest('.plan-row-group');
      const add = row.querySelector('.plan-row__add');
      const remove = row.querySelector('.plan-row__delete');
      const detailRow = row.querySelector('.plan-row__detail-row');
      const timerTime = document.querySelector('.timer-page #start-time');
      const typography = (element) => {
        const style = getComputedStyle(element);
        return {
          family: style.fontFamily,
          size: Number.parseFloat(style.fontSize),
          weight: style.fontWeight,
          stretch: style.fontStretch,
          numeric: style.fontVariantNumeric,
          spacing: style.letterSpacing,
          lineHeight: style.lineHeight,
          textAlign: style.textAlign,
          display: style.display,
          alignItems: style.alignItems,
          justifyContent: style.justifyContent,
        };
      };
      const box = (element) => element.getBoundingClientRect();
      const fieldsBox = box(fields);
      const rowBox = box(row);
      const detailBox = box(detail);
      const removeBox = box(remove);
      const detailRowBox = box(detailRow);
      const columns = getComputedStyle(fields)
        .gridTemplateColumns.split(' ')
        .map((value) => Number.parseFloat(value));
      const startBox = box(start);
      const endBox = box(end);
      const activityBox = box(activity);
      const addBox = box(add);
      const editStyle = getComputedStyle(
        start,
        '::-webkit-datetime-edit',
      );
      return {
        columns,
        gap: Number.parseFloat(getComputedStyle(fields).gap),
        startWidth: startBox.width,
        endWidth: endBox.width,
        activityWidth: activityBox.width,
        detailHeight: detailBox.height,
        detailBelowFields: detailBox.top >= fieldsBox.bottom,
        addInsideRow: row.contains(add),
        addAtLeft:
          Math.abs(addBox.left - detailRowBox.left) <= 1 &&
          addBox.right < detailBox.left,
        addSharesDetailRow:
          Math.abs(addBox.top - detailBox.top) <= 1 &&
          Math.abs(addBox.bottom - detailBox.bottom) <= 1,
        addUsesCompactSize:
          Math.abs(addBox.width - 44) <= 1 &&
          addBox.height >= 39,
        deleteSharesDetailRow:
          Math.abs(detailBox.top - removeBox.top) <= 1 &&
          Math.abs(detailBox.bottom - removeBox.bottom) <= 1 &&
          Math.abs(detailRowBox.top - detailBox.top) <= 1,
        detailBeforeDelete: detailBox.right < removeBox.left,
        deleteUsesReservedSpace:
          Math.abs(removeBox.width - 56) <= 1,
        noHorizontalOverflow:
          row.scrollWidth <= row.clientWidth &&
          fields.scrollWidth <= fields.clientWidth &&
          detailRowBox.left >= rowBox.left &&
          detailRowBox.right <= rowBox.right &&
          startBox.left >= fieldsBox.left &&
          startBox.right <= fieldsBox.right &&
          endBox.left >= fieldsBox.left &&
          endBox.right <= fieldsBox.right &&
          activityBox.left >= fieldsBox.left &&
          activityBox.right <= fieldsBox.right &&
          addBox.left >= detailRowBox.left &&
          addBox.right <= detailRowBox.right,
        planTimeTypography: typography(start),
        timerTimeTypography: typography(timerTime),
        planTimeCentering: {
          display: editStyle.display,
          alignItems: editStyle.alignItems,
          justifyContent: editStyle.justifyContent,
          textAlign: editStyle.textAlign,
        },
      };
    })()`);
    const equalQuarterColumns =
      compactPlanLayout.columns.length === 4 &&
      Math.max(...compactPlanLayout.columns) -
        Math.min(...compactPlanLayout.columns) <=
        1;
    const activityUsesHalfRow =
      Math.abs(
        compactPlanLayout.activityWidth -
          compactPlanLayout.startWidth * 2 -
          compactPlanLayout.gap,
      ) <= 1.5 &&
      Math.abs(
        compactPlanLayout.startWidth - compactPlanLayout.endWidth,
      ) <= 1;
    const {
      size: planTimeSize,
    } = compactPlanLayout.planTimeTypography;
    const {
      size: timerTimeSize,
    } = compactPlanLayout.timerTimeTypography;
    const sharedTimeStyle = (typography) => ({
      family: typography.family,
      weight: typography.weight,
      stretch: typography.stretch,
      numeric: typography.numeric,
      textAlign: typography.textAlign,
      display: typography.display,
      alignItems: typography.alignItems,
      justifyContent: typography.justifyContent,
    });
    check(
      equalQuarterColumns &&
        activityUsesHalfRow &&
        compactPlanLayout.detailHeight <= 42 &&
        compactPlanLayout.detailBelowFields &&
        compactPlanLayout.addInsideRow &&
        compactPlanLayout.addAtLeft &&
        compactPlanLayout.addSharesDetailRow &&
        compactPlanLayout.addUsesCompactSize &&
        compactPlanLayout.deleteSharesDetailRow &&
        compactPlanLayout.detailBeforeDelete &&
        compactPlanLayout.deleteUsesReservedSpace &&
        compactPlanLayout.noHorizontalOverflow &&
        planTimeSize === 17 &&
        planTimeSize <= timerTimeSize &&
        compactPlanLayout.planTimeCentering.display === 'flex' &&
        compactPlanLayout.planTimeCentering.alignItems === 'center' &&
        compactPlanLayout.planTimeCentering.justifyContent === 'center' &&
        compactPlanLayout.planTimeCentering.textAlign === 'center' &&
        JSON.stringify(
          sharedTimeStyle(compactPlanLayout.planTimeTypography),
        ) ===
          JSON.stringify(
            sharedTimeStyle(compactPlanLayout.timerTimeTypography),
          ),
      '320px 下计划时间保持 1:1:2，第二排为左侧添加、中间做法、右侧删除且不溢出',
    );

    await evaluate(
      "document.querySelector('.plan-page .habit-add').click()",
    );
    await waitFor(
      "document.querySelector('.habit-sheet h2')?.textContent?.trim() === '添加常用事项'",
      '未打开计划常用事项弹层',
    );
    await submitHabitName('计划模板', '模板做法\n第二行');
    await waitFor("!document.querySelector('.habit-sheet')", '计划常用事项未关闭');
    const independentTemplates = await evaluate(`({
      planNames: [...document.querySelectorAll('.plan-page .habit-pick')]
        .map((button) => button.textContent?.trim()),
      timerNames: [...document.querySelectorAll('.timer-page .habit-pick')]
        .map((button) => button.textContent?.trim()),
      planHabits: JSON.parse(localStorage.getItem('timebook.planHabits.v1') || '[]'),
      habits: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]'),
    })`);
    check(
      JSON.stringify(independentTemplates.planNames) ===
        JSON.stringify(['计划模板']) &&
        JSON.stringify(independentTemplates.timerNames) ===
          JSON.stringify(['阅读资料']) &&
        independentTemplates.planHabits[0]?.detail ===
          '模板做法\n第二行' &&
        independentTemplates.habits.every(
          (habit) => habit.name !== '计划模板',
        ),
      '计划常用事项使用独立存储且不污染事项页常做事项',
    );

    async function setPlanRow(index, values) {
      await evaluate(`(() => {
        const row = document.querySelectorAll('.plan-row')[${index}];
        const setValue = (input, value, prototype) => {
          const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set;
          setter.call(input, value);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const values = ${JSON.stringify(values)};
        const times = row.querySelectorAll('input[type="time"]');
        if (values.start !== undefined) {
          setValue(times[0], values.start, HTMLInputElement.prototype);
        }
        if (values.end !== undefined) {
          setValue(times[1], values.end, HTMLInputElement.prototype);
        }
        if (values.activity !== undefined) {
          setValue(
            row.querySelector('input[type="text"]'),
            values.activity,
            HTMLInputElement.prototype,
          );
        }
        if (values.detail !== undefined) {
          setValue(
            row.querySelector('textarea'),
            values.detail,
            HTMLTextAreaElement.prototype,
          );
        }
      })()`);
      await delay(70);
    }

    async function applyPlanTemplate(index) {
      await evaluate(
        `document.querySelectorAll('.plan-row')[${index}].querySelector('input[type="text"]').focus()`,
      );
      await delay(30);
      await evaluate(
        "document.querySelector('.plan-page .habit-pick').click()",
      );
      await delay(70);
    }

    async function changePlanDate(date) {
      await evaluate(`(() => {
        const input = document.querySelector('.plan-page .current-date-control__input');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(date)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await delay(50);
    }

    await setPlanRow(0, {
      start: '10:20',
      end: '11:00',
      activity: '写方案',
      detail: '先列提纲',
    });
    check(
      (await evaluate(
        "document.querySelectorAll('.plan-row').length === 1",
      )) &&
        (await evaluate(
          "document.querySelector('.plan-row-group .plan-row__add')?.getAttribute('aria-label') === '在第 1 行后添加计划'",
        )),
      '填写完当前计划后不会自动加行，当前卡片第二排保留添加按钮',
    );
    await evaluate(
      "document.querySelector('.plan-row-group .plan-row__add').click()",
    );
    await waitFor(
      "document.querySelectorAll('.plan-row').length === 2",
      '点击添加后未出现下一计划行',
    );
    await delay(35);
    const inheritedAfterFirst = await evaluate(`(() => {
      const next = document.querySelectorAll('.plan-row')[1];
      const times = next?.querySelectorAll('input[type="time"]') ?? [];
      const animation = next?.getAnimations()
        .find((item) => item.animationName === 'plan-row-unfold');
      return {
        start: times[0]?.value,
        end: times[1]?.value,
        entering: next?.classList.contains('is-entering') === true,
        animationName: animation?.animationName,
        animationDuration: animation?.effect?.getTiming().duration,
        addCount: document.querySelectorAll('.plan-row__add').length,
        everyRowHasAdd: [...document.querySelectorAll('.plan-row-group')]
          .every((group) => Boolean(group.querySelector('.plan-row__add'))),
      };
    })()`);
    await waitFor(
      "document.activeElement === document.querySelectorAll('.plan-row')[1]?.querySelector('input[type=\"text\"]')",
      '新计划展开结束后未聚焦事项输入框',
    );
    const focusedAddedRow = await evaluate(
      "document.activeElement === document.querySelectorAll('.plan-row')[1]?.querySelector('input[type=\"text\"]')",
    );
    check(
      inheritedAfterFirst.start === '11:00' &&
        inheritedAfterFirst.end === '11:00' &&
        inheritedAfterFirst.entering &&
        inheritedAfterFirst.animationName === 'plan-row-unfold' &&
        inheritedAfterFirst.animationDuration === 220 &&
        inheritedAfterFirst.addCount === 2 &&
        inheritedAfterFirst.everyRowHasAdd &&
        focusedAddedRow,
      '点击添加后新行继承上一项时间并展开，每行第二排都保留添加按钮',
    );
    await setPlanRow(0, { end: '11:05' });
    const syncedInheritedTimes = await evaluate(`(() => {
      const times = document.querySelectorAll('.plan-row')[1]
        ?.querySelectorAll('input[type="time"]') ?? [];
      return { start: times[0]?.value, end: times[1]?.value };
    })()`);
    check(
      syncedInheritedTimes.start === '11:05' &&
        syncedInheritedTimes.end === '11:05',
      '上一项结束时间变化时同步更新尚未编辑的新行起止时间',
    );
    await setPlanRow(0, { end: '11:00' });
    await setPlanRow(1, {
      start: '11:10',
      end: '11:40',
    });
    await applyPlanTemplate(1);
    await setPlanRow(0, { end: '11:00' });
    const editedInherited = await evaluate(`(() => {
      const times = document.querySelectorAll('.plan-row')[1]
        ?.querySelectorAll('input[type="time"]') ?? [];
      return { start: times[0]?.value, end: times[1]?.value };
    })()`);
    check(
      editedInherited.start === '11:10' &&
        editedInherited.end === '11:40',
      '继承行编辑后保留自己的时间，不再跟随上一项变化',
    );
    const autoRows = await evaluate(`(() => {
      const rows = [...document.querySelectorAll('.plan-row')];
      const second = rows[1];
      return {
        count: rows.length,
        start: second.querySelectorAll('input[type="time"]')[0]?.value,
        end: second.querySelectorAll('input[type="time"]')[1]?.value,
        activity: second.querySelector('input[type="text"]')?.value,
        detail: second.querySelector('textarea')?.value,
      };
    })()`);
    check(
      autoRows.count === 2 &&
        autoRows.start === '11:10' &&
        autoRows.end === '11:40' &&
        autoRows.activity === '计划模板' &&
        autoRows.detail === '模板做法\n第二行',
      '填完计划行后保持当前行数，常用事项只替换目标行',
    );

    await evaluate(
      "document.querySelectorAll('.plan-row-group')[1].querySelector('.plan-row__add').click()",
    );
    await waitFor(
      "document.querySelectorAll('.plan-row').length === 3",
      '点击第二行添加按钮后未插入新行',
    );
    await evaluate(
      "document.querySelectorAll('.plan-row')[1].querySelector('.plan-row__delete').click()",
    );
    await delay(50);
    const afterPlanDelete = await evaluate(`({
      count: document.querySelectorAll('.plan-row').length,
      firstActivity: document.querySelectorAll('.plan-row')[0]?.querySelector('input[type="text"]')?.value,
      lastEmpty: document.querySelectorAll('.plan-row')[1]?.querySelector('input[type="text"]')?.value === '',
      lastStart: document.querySelectorAll('.plan-row')[1]?.querySelectorAll('input[type="time"]')[0]?.value,
      lastEnd: document.querySelectorAll('.plan-row')[1]?.querySelectorAll('input[type="time"]')[1]?.value,
    })`);
    check(
      afterPlanDelete.count === 2 &&
        afterPlanDelete.firstActivity === '写方案' &&
        afterPlanDelete.lastEmpty &&
        afterPlanDelete.lastStart === '11:00' &&
        afterPlanDelete.lastEnd === '11:00',
      '删除计划行后保留内容，新末行重新继承上一项结束时间',
    );

    await setPlanRow(1, { start: '11:10', end: '11:40' });
    await applyPlanTemplate(1);
    await evaluate(
      "document.querySelectorAll('.plan-row-group')[1].querySelector('.plan-row__add').click()",
    );
    await waitFor(
      "document.querySelectorAll('.plan-row').length === 3",
      '点击第二行添加按钮后未继续插入新行',
    );
    await setPlanRow(2, {
      start: '14:00',
      end: '14:30',
      activity: '无记录计划',
      detail: '',
    });
    await evaluate("document.querySelector('.plan-save-button').click()");
    await delay(80);
    const savedPlanState = await evaluate(`(() => {
      const plans = JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]');
      return {
        toast: document.querySelector('.toast')?.textContent?.trim(),
        plan: plans.find((item) => item.date === ${JSON.stringify(planInitial.date)}),
        rows: document.querySelectorAll('.plan-row').length,
        lastActivity: document.querySelectorAll('.plan-row')[2]?.querySelector('input[type="text"]')?.value,
        lastStart: document.querySelectorAll('.plan-row')[2]?.querySelectorAll('input[type="time"]')[0]?.value,
        lastEnd: document.querySelectorAll('.plan-row')[2]?.querySelectorAll('input[type="time"]')[1]?.value,
      };
    })()`);
    check(
      savedPlanState.toast === '计划已保存' &&
        savedPlanState.plan?.items.length === 3 &&
        savedPlanState.plan.items[0]?.startTime === '10:20' &&
        savedPlanState.plan.items[0]?.activity === '写方案' &&
        savedPlanState.plan.items[1]?.detail === '模板做法\n第二行' &&
        savedPlanState.plan.items[2]?.activity === '无记录计划' &&
        savedPlanState.plan.items[2]?.detail === '' &&
        savedPlanState.rows === 3 &&
        savedPlanState.lastActivity === '无记录计划' &&
        savedPlanState.lastStart === '14:00' &&
        savedPlanState.lastEnd === '14:30',
      '保存计划时只写入已填写的计划行，保存后不自动补空行',
    );

    await evaluate(
      "document.querySelectorAll('.plan-row-group')[2].querySelector('.plan-row__add').click()",
    );
    await waitFor(
      "document.querySelectorAll('.plan-row').length === 4",
      '保存后点击添加未出现新的继承行',
    );
    await setPlanRow(0, { activity: '写方案（修订）' });
    await evaluate("document.querySelector('.plan-save-button').click()");
    await delay(60);
    const overwrittenPlan = await evaluate(`(() => {
      const plans = JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]');
      const plan = plans.find((item) => item.date === ${JSON.stringify(planInitial.date)});
      const last = document.querySelectorAll('.plan-row')[2];
      return {
        count: plans.length,
        items: plan?.items.length,
        activity: plan?.items[0]?.activity,
        rows: document.querySelectorAll('.plan-row').length,
        lastActivity: last?.querySelector('input[type="text"]')?.value,
      };
    })()`);
    check(
      overwrittenPlan.count === 1 &&
        overwrittenPlan.items === 3 &&
        overwrittenPlan.activity === '写方案（修订）' &&
        overwrittenPlan.rows === 3 &&
        overwrittenPlan.lastActivity === '无记录计划',
      '同一日期重复保存会整天覆盖并忽略未编辑的继承占位行',
    );

    await changePlanDate(planInitial.previousDate);
    await setPlanRow(0, {
      start: '08:00',
      end: '08:30',
      activity: '临时日期计划',
      detail: '',
    });
    await evaluate("document.querySelector('.plan-save-button').click()");
    await delay(60);
    await evaluate("document.querySelector('.plan-clear-button').click()");
    await waitFor(
      "Boolean(document.querySelector('.confirm-dialog'))",
      '点击清空后未出现确认弹窗',
    );
    const clearPrompt = await evaluate(`({
      message: document.querySelector('.confirm-dialog p')?.textContent?.trim(),
      buttons: [...document.querySelectorAll('.confirm-dialog button')]
        .map((button) => button.textContent?.trim()),
      activity: document.querySelector('.plan-row input[type="text"]')?.value,
      rootInert: document.getElementById('root')?.inert === true,
    })`);
    await evaluate(`[...document.querySelectorAll('.confirm-dialog button')]
      .find((button) => button.textContent?.trim() === '取消').click()`);
    await delay(50);
    const clearCancelState = await evaluate(`({
      dialogClosed: !document.querySelector('.confirm-dialog'),
      activity: document.querySelector('.plan-row input[type="text"]')?.value,
      focusedClear: document.activeElement?.classList.contains('plan-clear-button'),
    })`);
    await evaluate("document.querySelector('.plan-clear-button').click()");
    await waitFor(
      "Boolean(document.querySelector('.confirm-dialog'))",
      '第二次点击清空后未出现确认弹窗',
    );
    await evaluate(`[...document.querySelectorAll('.confirm-dialog button')]
      .find((button) => button.textContent?.trim() === '确认清空').click()`);
    await delay(80);
    const clearedDraftState = await evaluate(`(() => {
      const plans = JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]');
      return {
        rows: document.querySelectorAll('.plan-row').length,
        firstEmpty: document.querySelector('.plan-row input[type="text"]')?.value === '',
        savedStillPresent: plans.some((plan) => plan.date === ${JSON.stringify(planInitial.previousDate)}),
        buttons: [...document.querySelectorAll('.plan-save-bar button')]
          .map((button) => button.textContent?.trim()),
      };
    })()`);
    await evaluate("document.querySelector('.plan-save-button').click()");
    await delay(60);
    const datePlans = await evaluate(`(() => {
      const plans = JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]');
      return {
        dates: plans.map((item) => item.date).sort(),
        currentDate: document.querySelector('.plan-page .current-date-control__input')?.value,
      };
    })()`);
    check(
      JSON.stringify(datePlans.dates) ===
        JSON.stringify([planInitial.date]) &&
        datePlans.currentDate === planInitial.previousDate &&
        clearedDraftState.rows === 1 &&
        clearedDraftState.firstEmpty &&
        clearedDraftState.savedStillPresent &&
        clearPrompt.message === '确定清空当前编辑的全部计划事项吗？' &&
        JSON.stringify(clearPrompt.buttons) ===
          JSON.stringify(['取消', '确认清空']) &&
        clearPrompt.activity === '临时日期计划' &&
        clearPrompt.rootInert &&
        clearCancelState.dialogClosed &&
        clearCancelState.activity === '临时日期计划' &&
        clearCancelState.focusedClear &&
        JSON.stringify(clearedDraftState.buttons) ===
          JSON.stringify(['清空', '保存']),
      '清空前弹出确认，取消保留草稿，确认后重置且保存才删除该日计划',
    );

    await changePlanDate(planInitial.date);
    await setPlanRow(0, { activity: '未保存的临时改动' });
    await evaluate(`[...document.querySelectorAll('.site-nav__link')]
      .find((link) => link.textContent?.trim() === '总结').click()`);
    await waitFor(
      "Boolean(document.querySelector('.confirm-dialog'))",
      '未保存计划离开时未出现确认弹窗',
    );
    const planLeavePrompt = await evaluate(`({
      role: document.querySelector('.confirm-dialog')?.getAttribute('role'),
      message: document.querySelector('.confirm-dialog p')?.textContent?.trim(),
      buttons: [...document.querySelectorAll('.confirm-dialog button')]
        .map((button) => button.textContent?.trim()),
      focusedCancel: document.activeElement?.textContent?.trim() === '继续编辑',
      rootInert: document.getElementById('root')?.inert === true,
    })`);
    await evaluate(`[...document.querySelectorAll('.confirm-dialog button')]
      .find((button) => button.textContent?.trim() === '继续编辑').click()`);
    await delay(40);
    const stayAfterCancel = await evaluate(`({
      hash: location.hash,
      activity: document.querySelectorAll('.plan-row')[0]?.querySelector('input[type="text"]')?.value,
    })`);
    await evaluate(`[...document.querySelectorAll('.site-nav__link')]
      .find((link) => link.textContent?.trim() === '总结').click()`);
    await waitFor(
      "Boolean(document.querySelector('.confirm-dialog'))",
      '第二次离开时未出现确认弹窗',
    );
    await evaluate(`[...document.querySelectorAll('.confirm-dialog button')]
      .find((button) => button.textContent?.trim() === '放弃修改').click()`);
    await delay(80);
    check(
      planLeavePrompt.role === 'alertdialog' &&
        planLeavePrompt.message === '计划尚未保存，确定放弃这些修改吗？' &&
        JSON.stringify(planLeavePrompt.buttons) ===
          JSON.stringify(['继续编辑', '放弃修改']) &&
        planLeavePrompt.focusedCancel &&
        planLeavePrompt.rootInert &&
        stayAfterCancel.hash === '#/plans' &&
        stayAfterCancel.activity === '未保存的临时改动' &&
        (await evaluate('location.hash')) === '#/summary',
      '未保存计划离开时确认弹窗可继续编辑或放弃离开',
    );

    await evaluate("location.hash = '#/plans'");
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日计划'",
      '未返回计划页',
    );
    await delay(80);
    const restoredPlan = await evaluate(`(() => {
      const rows = [...document.querySelectorAll('.plan-row')];
      return {
        activity: rows[0]?.querySelector('input[type="text"]')?.value,
        trailingStart: rows.at(-1)?.querySelectorAll('input[type="time"]')[0]?.value,
        trailingEnd: rows.at(-1)?.querySelectorAll('input[type="time"]')[1]?.value,
      };
    })()`);
    check(
      restoredPlan.activity === '写方案（修订）' &&
        restoredPlan.trailingStart === '14:00' &&
        restoredPlan.trailingEnd === '14:30',
      '确认放弃后会丢弃草稿并恢复该日期已保存计划',
    );

    await setPlanRow(0, { activity: '日期切换临时改动' });
    await changePlanDate(planInitial.previousDate);
    await waitFor(
      "Boolean(document.querySelector('.confirm-dialog'))",
      '切换日期时未出现未保存确认',
    );
    await evaluate(`[...document.querySelectorAll('.confirm-dialog button')]
      .find((button) => button.textContent?.trim() === '继续编辑').click()`);
    await delay(40);
    const dateCancel = await evaluate(`({
      date: document.querySelector('.plan-page .current-date-control__input')?.value,
      activity: document.querySelectorAll('.plan-row')[0]?.querySelector('input[type="text"]')?.value,
    })`);
    await changePlanDate(planInitial.previousDate);
    await waitFor(
      "Boolean(document.querySelector('.confirm-dialog'))",
      '第二次切换日期时未出现未保存确认',
    );
    await evaluate(`[...document.querySelectorAll('.confirm-dialog button')]
      .find((button) => button.textContent?.trim() === '放弃修改').click()`);
    await delay(80);
    const dateDiscard = await evaluate(`({
      date: document.querySelector('.plan-page .current-date-control__input')?.value,
      rows: document.querySelectorAll('.plan-row').length,
    })`);
    check(
      dateCancel.date === planInitial.date &&
        dateCancel.activity === '日期切换临时改动' &&
        dateDiscard.date === planInitial.previousDate &&
        dateDiscard.rows === 1,
      '计划未保存时切换日期会确认，放弃后加载目标日期空白计划',
    );

    await changePlanDate(planInitial.date);
    await evaluate(`(() => {
      const records = [
        {
          id: 'plan-match-a',
          startTime: ${JSON.stringify(planInitial.date)} + 'T10:25',
          endTime: ${JSON.stringify(planInitial.date)} + 'T11:20',
          activity: '实际记录 A',
          detail: '记录做法 A',
          durationMinutes: 55,
          createdAt: ${JSON.stringify(planInitial.date)} + 'T11:20:00.000Z',
        },
        {
          id: 'plan-match-c',
          startTime: ${JSON.stringify(planInitial.date)} + 'T11:20',
          endTime: ${JSON.stringify(planInitial.date)} + 'T12:00',
          activity: '实际记录 C',
          detail: '',
          durationMinutes: 40,
          createdAt: ${JSON.stringify(planInitial.date)} + 'T12:00:00.000Z',
        },
        {
          id: 'plan-match-early',
          startTime: ${JSON.stringify(planInitial.date)} + 'T09:00',
          endTime: ${JSON.stringify(planInitial.date)} + 'T09:30',
          activity: '早于计划的记录',
          detail: '未匹配做法',
          durationMinutes: 30,
          createdAt: ${JSON.stringify(planInitial.date)} + 'T09:30:00.000Z',
        },
      ];
      localStorage.setItem('timebook.records.v1', JSON.stringify(records));
    })()`);
    await reload();
    await evaluate("location.hash = '#/summary'");
    await delay(100);
    const mergedSummaryCollapsed = await evaluate(`({
      date: document.querySelector('.summary-page:not(.actual-page) .daily-toggle__date')?.textContent?.trim(),
      meta: document.querySelector('.summary-page:not(.actual-page) .daily-toggle__meta')?.textContent?.trim(),
    })`);
    await evaluate("document.querySelector('.summary-page:not(.actual-page) .daily-toggle').click()");
    await delay(80);
    const mergedSummary = await evaluate(`(() => {
      const page = document.querySelector('.summary-page:not(.actual-page)');
      const groups = [...page.querySelectorAll('.daily-table__plan-group')];
      const unmatched = page.querySelector('.daily-table__unmatched-group');
      const timelineRows = [...page.querySelectorAll('.daily-table__timeline-group tr')];
      const timeline = timelineRows.map((row) => ({
        kind: row.classList.contains('daily-table__plan-row') ? 'plan' : 'record',
        activity: row.querySelector('.daily-table__activity')?.textContent?.trim(),
        time: row.querySelector('.daily-table__time-range')?.textContent?.replace(/\\s+/g, ''),
        duration: row.querySelector('.daily-table__duration')?.textContent?.trim(),
      }));
      const firstPlan = timelineRows.find((row) => row.classList.contains('daily-table__plan-row'));
      const firstRecord = timelineRows.find((row) => row.classList.contains('daily-table__record-row'));
      const firstContentCell = firstPlan?.querySelector('.daily-table__content');
      const firstContentBounds = firstContentCell?.getBoundingClientRect();
      const recordActivity = firstRecord?.querySelector('.daily-table__activity');
      const recordDetail = firstRecord?.querySelector('.daily-table__detail');
      const planActivity = firstPlan?.querySelector('.daily-table__activity');
      const durations = [...page.querySelectorAll('.daily-table__duration')];
      const firstTimeCell = firstPlan?.querySelector('.daily-table__time');
      const firstTimeRange = firstPlan?.querySelector('.daily-table__time-range');
      const firstDuration = firstPlan?.querySelector('.daily-table__duration');
      const timeCellBounds = firstTimeCell?.getBoundingClientRect();
      const timeRangeBounds = firstTimeRange?.getBoundingClientRect();
      const durationBounds = firstDuration?.getBoundingClientRect();
      const durationStyle = firstDuration ? getComputedStyle(firstDuration) : null;
      const table = page.querySelector('.daily-table');
      const tableBodies = [...(table?.querySelectorAll('tbody') ?? [])];
      const firstBodyRows = [...(tableBodies[0]?.rows ?? [])];
      const secondBodyRows = [...(tableBodies[1]?.rows ?? [])];
      const firstRowBounds = firstBodyRows[0]?.getBoundingClientRect();
      const secondRowBounds = firstBodyRows[1]?.getBoundingClientRect();
      const thirdRowBounds = firstBodyRows[2]?.getBoundingClientRect();
      const firstBodyLastBounds = firstBodyRows[firstBodyRows.length - 1]?.getBoundingClientRect();
      const secondBodyFirstBounds = secondBodyRows[0]?.getBoundingClientRect();
      const firstLeftCell = firstBodyRows[0]?.querySelector('td');
      const joinedFirstCell = firstBodyRows[firstBodyRows.length - 1]?.querySelector('td');
      const joinedSecondCell = secondBodyRows[0]?.querySelector('td');
      return {
        groups: groups.map((group) => ({
          plan: group.querySelector('.daily-table__plan-row .daily-table__activity')?.textContent?.trim(),
          planTime: group.querySelector('.daily-table__plan-row .daily-table__time-range')?.textContent?.replace(/\\s+/g, ''),
          planDuration: group.querySelector('.daily-table__plan-row .daily-table__duration')?.textContent?.trim(),
          records: [...group.querySelectorAll('.daily-table__record-row')]
            .map((row) => ({
              time: row.querySelector('.daily-table__time-range')?.textContent?.replace(/\\s+/g, ''),
              activity: row.querySelector('.daily-table__activity')?.textContent?.trim(),
              duration: row.querySelector('.daily-table__duration')?.textContent?.trim(),
            })),
        })),
        timeline,
        unmatchedLabelCount: page.querySelectorAll('.daily-table__group-label').length,
        unmatchedRecords: [...(unmatched?.querySelectorAll('.daily-table__record-row') ?? [])]
          .map((row) => row.querySelector('.daily-table__activity')?.textContent?.trim()),
        unmatchedDurations: [...(unmatched?.querySelectorAll('.daily-table__record-row') ?? [])]
          .map((row) => row.querySelector('.daily-table__duration')?.textContent?.trim()),
        planColor: planActivity ? getComputedStyle(planActivity).color : '',
        recordColor: recordActivity ? getComputedStyle(recordActivity).color : '',
        recordDetailColor: recordDetail ? getComputedStyle(recordDetail).color : '',
        durationColor: durations[0] ? getComputedStyle(durations[0]).color : '',
        durationCount: durations.length,
        timeContentGap: Boolean(timeRangeBounds && firstContentBounds)
          ? firstContentBounds.left - timeRangeBounds.right
          : 0,
        timeColumnWidth: timeCellBounds?.width ?? 0,
        durationCentered: Boolean(
          timeCellBounds &&
          timeRangeBounds &&
          durationBounds &&
          durationStyle,
        ) &&
          durationStyle.alignItems === 'center' &&
          durationStyle.justifyContent === 'center' &&
          (() => {
            const offset =
            (durationBounds.left + durationBounds.right) / 2 -
              (timeCellBounds.left + timeCellBounds.right) / 2;
            return offset >= 2 && offset <= 4;
          })() &&
          Math.abs(
            (durationBounds.top + durationBounds.bottom) / 2 -
              (timeRangeBounds.bottom + timeCellBounds.bottom) / 2,
          ) <= 1,
        noAggregate: durations.every((node) => {
          const text = node.textContent ?? '';
          return !text.includes('共') && !text.includes('总耗时');
        }),
        noDurationLabels: durations.every((node) => {
          const text = node.textContent?.trim() ?? '';
          return !text.startsWith('计划') && !text.startsWith('实际');
        }),
        outerSolid: timelineRows[0] ? getComputedStyle(timelineRows[0].querySelector('td')).borderTopStyle : '',
        dashedSeparator: timelineRows[1] ? getComputedStyle(timelineRows[1].querySelector('td')).borderTopStyle : '',
        borderSpacing: table ? getComputedStyle(table).borderSpacing : '',
        rowGapsConnected: Boolean(
          firstRowBounds &&
          secondRowBounds &&
          thirdRowBounds &&
          firstBodyLastBounds &&
          secondBodyFirstBounds,
        ) &&
          Math.abs(secondRowBounds.top - firstRowBounds.bottom) <= 1 &&
          Math.abs(thirdRowBounds.top - secondRowBounds.bottom) <= 1 &&
          Math.abs(secondBodyFirstBounds.top - firstBodyLastBounds.bottom) <= 1 &&
          [...(table?.querySelectorAll('tbody tr') ?? [])].every((row) => {
            const cell = row.querySelector('td');
            return cell ? getComputedStyle(cell).borderLeftStyle === 'solid' : false;
          }),
        timelineConnected: timelineRows.every((row, index) =>
          index === 0 ||
          Math.abs(row.getBoundingClientRect().top -
            timelineRows[index - 1].getBoundingClientRect().bottom) <= 1),
        timelineBodyCount: tableBodies.length,
        outerRadius: firstLeftCell ? getComputedStyle(firstLeftCell).borderTopLeftRadius : '',
        joinedRadii: [
          joinedFirstCell ? getComputedStyle(joinedFirstCell).borderBottomLeftRadius : '',
          joinedSecondCell ? getComputedStyle(joinedSecondCell).borderTopLeftRadius : '',
        ],
      };
    })()`);
    check(
      mergedSummaryCollapsed.date ===
        `${new Date(planInitial.date + 'T00:00').getFullYear()}年${new Date(planInitial.date + 'T00:00').getMonth() + 1}月${new Date(planInitial.date + 'T00:00').getDate()}日` &&
        mergedSummaryCollapsed.meta === '3项计划 · 3条记录',
      '总结日期按钮合并已保存计划与记录并分别显示数量',
    );
    check(
      JSON.stringify(mergedSummary.timeline.map(({ kind, activity, duration }) =>
        ({ kind, activity, duration }))) ===
          JSON.stringify([
            { kind: 'record', activity: '早于计划的记录', duration: '30分钟' },
            { kind: 'plan', activity: '写方案（修订）', duration: '40分钟' },
            { kind: 'record', activity: '实际记录 A', duration: '55分钟' },
            { kind: 'plan', activity: '计划模板', duration: '30分钟' },
            { kind: 'record', activity: '实际记录 C', duration: '40分钟' },
            { kind: 'plan', activity: '无记录计划', duration: '30分钟' },
          ]) &&
        mergedSummary.unmatchedLabelCount === 0 &&
        mergedSummary.unmatchedRecords.length === 0,
      '总结按开始时间合并计划和唯一记录，早于首项计划的记录排在最前',
    );
    check(
      mergedSummary.planColor === 'rgb(110, 102, 92)' &&
        mergedSummary.recordColor === 'rgb(166, 90, 58)' &&
        mergedSummary.recordDetailColor === 'rgb(138, 72, 48)' &&
        mergedSummary.durationColor === 'rgb(138, 106, 22)' &&
        mergedSummary.durationCount === 6 &&
        mergedSummary.timeColumnWidth >= 119 &&
        mergedSummary.timeContentGap >= 20 &&
        mergedSummary.durationCentered &&
        mergedSummary.noDurationLabels &&
        mergedSummary.noAggregate &&
        mergedSummary.outerSolid === 'solid' &&
        mergedSummary.dashedSeparator === 'dashed',
      '总结左右列间距加宽且时长保持视觉居中、双色与连续边框',
    );
    check(
      /^0px(?: 0px)?$/.test(mergedSummary.borderSpacing) &&
        mergedSummary.timelineConnected &&
        mergedSummary.timelineBodyCount === 1 &&
        mergedSummary.outerRadius === '8px' &&
        mergedSummary.joinedRadii[0] === '8px',
      '总结时间线连续连接且只有整张表格最外侧保留圆角',
    );

    await evaluate(`(() => {
      const plans = JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]');
      plans.push({
        date: '2026-12-30',
        updatedAt: '2026-12-30T00:00:00.000Z',
        items: [{
          id: 'plan-only-day',
          startTime: '09:00',
          endTime: '10:00',
          activity: '只有计划',
          detail: '',
        }],
      });
      localStorage.setItem('timebook.plans.v1', JSON.stringify(plans));
    })()`);
    await reload();
    await evaluate("location.hash = '#/actual'");
    await delay(340);
    const actualCollapsed = await evaluate(`({
      dates: document.querySelectorAll('.actual-page .daily-toggle').length,
      meta: document.querySelector('.actual-page .daily-toggle__meta')?.textContent?.trim(),
    })`);
    await evaluate("document.querySelector('.actual-page .daily-toggle').click()");
    await delay(60);
    const actualExpanded = await evaluate(`({
      planRows: document.querySelectorAll('.actual-page .daily-table__plan-row').length,
      records: [...document.querySelectorAll('.actual-page .daily-table__record-row')]
        .map((row) => row.querySelector('.daily-table__activity')?.textContent?.trim()),
      selected: document.querySelectorAll('.actual-page .is-current-plan').length,
    })`);
    await evaluate(`(() => {
      const page = document.querySelector('.actual-page');
      const fire = (type) => page.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 31,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: type === 'pointerdown' ? 1 : 0,
        clientX: 180,
        clientY: 620,
      }));
      fire('pointerdown');
      fire('pointerup');
    })()`);
    await delay(20);
    const actualAfterSingleTap = await evaluate(
      "document.querySelectorAll('.actual-page .daily-toggle[aria-expanded=\"true\"]').length",
    );
    await evaluate(`(() => {
      const page = document.querySelector('.actual-page');
      const fire = (type) => page.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 31,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: type === 'pointerdown' ? 1 : 0,
        clientX: 181,
        clientY: 621,
      }));
      fire('pointerdown');
      fire('pointerup');
    })()`);
    await delay(30);
    const actualAfterDoubleTap = await evaluate(
      "document.querySelectorAll('.actual-page .daily-toggle[aria-expanded=\"true\"]').length",
    );
    await evaluate("document.querySelector('.actual-page .daily-toggle').click()");
    await delay(30);
    await evaluate(`(() => {
      const row = document.querySelector('.actual-page .daily-table__record-row');
      const fire = (type) => row.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 32,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: type === 'pointerdown' ? 1 : 0,
        clientX: 200,
        clientY: 300,
      }));
      for (let index = 0; index < 2; index += 1) {
        fire('pointerdown');
        fire('pointerup');
      }
    })()`);
    await delay(20);
    const actualAfterRowDoubleTap = await evaluate(
      "document.querySelectorAll('.actual-page .daily-toggle[aria-expanded=\"true\"]').length",
    );
    check(
      actualCollapsed.dates === 1 &&
        actualCollapsed.meta === '3条记录' &&
        actualExpanded.planRows === 0 &&
        actualExpanded.selected === 0 &&
        JSON.stringify(actualExpanded.records) ===
          JSON.stringify(['早于计划的记录', '实际记录 A', '实际记录 C']) &&
        actualAfterSingleTap === 1 &&
        actualAfterDoubleTap === 0 &&
        actualAfterRowDoubleTap === 1,
      '实际页只展示有记录的日期与唯一记录，并支持双击空白处收起',
    );

    await evaluate(`(() => {
      const dates = [
        '2026-12-19',
        '2026-12-20',
        '2026-12-21',
        '2026-12-22',
        '2026-12-23',
        '2026-12-24',
      ];
      const habits = Array.from({ length: 24 }, (_, index) => ({
        id: \`habit-\${index}\`,
        name: \`用于滚动测试的常做事项 \${index + 1}\`,
        createdAt: new Date().toISOString(),
      }));
      const records = dates.flatMap((stamp, dayIndex) => [
        {
          id: \`record-\${dayIndex}-late\`,
          startTime: \`\${stamp}T11:00\`,
          endTime: \`\${stamp}T12:00\`,
          activity: \`\${stamp} 晚间事项\`,
          detail: \`\${stamp} 晚间具体做法\`,
          durationMinutes: 60,
          createdAt: \`\${stamp}T12:00:00.000Z\`,
        },
        {
          id: \`record-\${dayIndex}-early\`,
          startTime: \`\${stamp}T09:00\`,
          endTime: \`\${stamp}T10:00\`,
          activity: \`\${stamp} 早间事项\`,
          detail: \`\${stamp} 早间第一行\\n\${stamp} 早间第二行\`,
          durationMinutes: 60,
          createdAt: \`\${stamp}T09:00:00.000Z\`,
        },
        {
          id: \`record-\${dayIndex}-morning\`,
          startTime: \`\${stamp}T10:00\`,
          endTime: \`\${stamp}T11:00\`,
          activity: \`\${stamp} 上午事项\`,
          detail: '',
          durationMinutes: 60,
          createdAt: \`\${stamp}T10:00:00.000Z\`,
        },
      ]);
      localStorage.setItem('timebook.habits.v1', JSON.stringify(habits));
      localStorage.setItem('timebook.records.v1', JSON.stringify(records));
      localStorage.removeItem('timebook.plans.v1');
      localStorage.removeItem('timebook.planHabits.v1');
    })()`);
    await reload();
    await evaluate("location.hash = '#/'");
    await delay(340);
    const manyHabitsLayout = await evaluate(`(() => {
      const box = document.querySelector('.timer-page');
      const style = getComputedStyle(box);
      box.scrollTop = 80;
      const pickButtons = [...document.querySelectorAll('.timer-page .habit-picks > button')];
      return {
        overflowY: style.overflowY,
        scrollHeight: box.scrollHeight,
        clientHeight: box.clientHeight,
        scrollTop: box.scrollTop,
        pickCount: pickButtons.length,
        lastIsAdd: pickButtons.at(-1)?.classList.contains('habit-add'),
        storedDetails: JSON.parse(localStorage.getItem('timebook.habits.v1') || '[]')
          .map((item) => item.detail),
        pageScrollLocked: document.documentElement.scrollHeight <= window.innerHeight &&
          document.body.scrollHeight <= window.innerHeight,
      };
    })()`);
    check(
      manyHabitsLayout.overflowY === 'auto' &&
        manyHabitsLayout.scrollHeight > manyHabitsLayout.clientHeight &&
        manyHabitsLayout.scrollTop > 0 &&
        manyHabitsLayout.pickCount === 25 &&
        manyHabitsLayout.lastIsAdd &&
        manyHabitsLayout.storedDetails.length === 24 &&
        manyHabitsLayout.storedDetails.every((detail) => detail === '') &&
        manyHabitsLayout.pageScrollLocked,
      '大量旧版常做事项自动补齐空具体做法，页面仅在计时页内部滚动',
    );

    await evaluate("location.hash = '#/records'");
    await waitFor(
      "location.hash === '#/summary'",
      '旧记录地址未转到每日总结',
    );
    const recordsRoute = await evaluate(`({
      hash: location.hash,
      heading: document.querySelector('.page-panel[data-active="true"] h1')?.textContent?.trim(),
      recordPageAbsent: !document.querySelector('.records-page'),
      panelCount: document.querySelectorAll('.page-panel').length,
    })`);
    check(
      recordsRoute.hash === '#/summary' &&
        recordsRoute.heading === '每日总结' &&
        recordsRoute.recordPageAbsent &&
        recordsRoute.panelCount === 4,
      '旧记录地址自动转到每日总结且记录页不再挂载',
    );

    await delay(340);
    const summaryCollapsed = await evaluate(`(() => ({
      dates: [...document.querySelectorAll('.summary-page .daily-toggle__date')].map((node) => node.textContent?.trim()),
      metas: [...document.querySelectorAll('.summary-page .daily-toggle__meta')].map((node) => node.textContent?.trim()),
      expanded: [...document.querySelectorAll('.summary-page .daily-toggle')].map((button) => button.getAttribute('aria-expanded')),
      panelCount: document.querySelectorAll('.summary-page .daily-panel').length,
      pageScrollLocked: document.documentElement.scrollHeight <= window.innerHeight &&
        document.body.scrollHeight <= window.innerHeight,
    }))()`);
    check(
      JSON.stringify(summaryCollapsed.dates) ===
        JSON.stringify([
          '2026年12月24日',
          '2026年12月23日',
          '2026年12月22日',
          '2026年12月21日',
          '2026年12月20日',
          '2026年12月19日',
        ]) &&
        summaryCollapsed.metas.every((meta) => meta === '3条记录') &&
        summaryCollapsed.expanded.every((value) => value === 'false') &&
        summaryCollapsed.panelCount === 0 &&
        summaryCollapsed.pageScrollLocked,
      '每日总结按日期倒序生成按钮，默认全部收起并显示记录数量',
    );

    await evaluate("document.querySelector('.summary-page .daily-toggle').click()");
    await delay(60);
    if (process.env.E2E_SCREENSHOT_DIR) {
      mkdirSync(process.env.E2E_SCREENSHOT_DIR, { recursive: true });
      const screenshot = await page.send('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
      });
      writeFileSync(
        path.join(
          process.env.E2E_SCREENSHOT_DIR,
          'timebook-mobile-summary-expanded.png',
        ),
        Buffer.from(screenshot.data, 'base64'),
      );
    }
    const summaryExpanded = await evaluate(`(() => {
      const box = document.querySelector('.summary-page .summary-scroll-box');
      box.scrollTop = 70;
      const rows = [...document.querySelectorAll('.summary-page .daily-table__record-row')];
      return {
        expandedCount: document.querySelectorAll('.summary-page .daily-toggle[aria-expanded="true"]').length,
        firstExpanded: document.querySelector('.summary-page .daily-toggle')?.getAttribute('aria-expanded'),
        panelHeading: document.querySelector('.summary-page .daily-panel__date')?.textContent?.trim(),
        headerCount: document.querySelectorAll('.summary-page .daily-table th, .daily-table thead').length,
        groupLabelCount: document.querySelectorAll('.summary-page .daily-table__group-label').length,
        times: rows.map((row) => row.querySelector('.daily-table__time-range')?.textContent?.trim()),
        activities: rows.map((row) => row.querySelector('.daily-table__activity')?.textContent?.trim()),
        details: rows.map((row) => row.querySelector('.daily-table__detail')?.textContent),
        cellsPerRow: rows.map((row) => row.querySelectorAll('td').length),
        semanticTable: document.querySelector('.summary-page .daily-table')?.tagName === 'TABLE',
        boxOverflowY: getComputedStyle(box).overflowY,
        boxScrollHeight: box.scrollHeight,
        boxClientHeight: box.clientHeight,
        boxScrollTop: box.scrollTop,
        pageScrollLocked: document.documentElement.scrollHeight <= window.innerHeight &&
          document.body.scrollHeight <= window.innerHeight,
      };
    })()`);
    check(
      summaryExpanded.expandedCount === 1 &&
        summaryExpanded.firstExpanded === 'true' &&
        summaryExpanded.panelHeading === '2026年12月24日' &&
        summaryExpanded.headerCount === 0 &&
        summaryExpanded.groupLabelCount === 0 &&
        summaryExpanded.semanticTable &&
        summaryExpanded.cellsPerRow.every((count) => count === 2) &&
        JSON.stringify(summaryExpanded.times) ===
          JSON.stringify(['09:00-10:00', '10:00-11:00', '11:00-12:00']) &&
        JSON.stringify(summaryExpanded.activities) ===
          JSON.stringify([
            '2026-12-24 早间事项',
            '2026-12-24 上午事项',
            '2026-12-24 晚间事项',
          ]) &&
        JSON.stringify(summaryExpanded.details) ===
          JSON.stringify([
            '2026-12-24 早间第一行\n2026-12-24 早间第二行',
            '（未填写）',
            '2026-12-24 晚间具体做法',
          ]),
      '展开日期后显示中文日期、两列表格、起止时间、事项与多行具体做法，并按时间从早到晚排列',
    );
    check(
      summaryExpanded.boxOverflowY === 'auto' &&
        summaryExpanded.boxScrollHeight > summaryExpanded.boxClientHeight &&
        summaryExpanded.boxScrollTop > 0 &&
        summaryExpanded.pageScrollLocked,
      '每日总结展开内容只在固定大框内部滚动',
    );

    await evaluate("document.querySelectorAll('.summary-page .daily-toggle')[1].click()");
    await delay(60);
    const accordionSwitched = await evaluate(`({
      expandedDates: [...document.querySelectorAll('.summary-page .daily-toggle[aria-expanded="true"] .daily-toggle__date')]
        .map((node) => node.textContent?.trim()),
      openPanelDates: [...document.querySelectorAll('.summary-page .daily-panel__date')]
        .map((node) => node.textContent?.trim()),
      panelCount: document.querySelectorAll('.summary-page .daily-panel').length,
    })`);
    check(
      JSON.stringify(accordionSwitched.expandedDates) ===
        JSON.stringify(['2026年12月23日']) &&
        JSON.stringify(accordionSwitched.openPanelDates) ===
          JSON.stringify(['2026年12月23日']) &&
        accordionSwitched.panelCount === 1,
      '点击另一日期时自动收起前一天，保持单开手风琴',
    );

    await evaluate("document.querySelectorAll('.summary-page .daily-toggle')[1].click()");
    await delay(60);
    const accordionClosed = await evaluate(`({
      expandedCount: document.querySelectorAll('.summary-page .daily-toggle[aria-expanded="true"]').length,
      panelCount: document.querySelectorAll('.summary-page .daily-panel').length,
    })`);
    check(
      accordionClosed.expandedCount === 0 &&
        accordionClosed.panelCount === 0,
      '再次点击当前日期可收起汇总表格',
    );
    await evaluate("document.querySelector('.summary-page .daily-toggle').click()");
    await delay(20);
    await evaluate(`(() => {
      const page = document.querySelector('.summary-page');
      const fire = (type) => page.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 30,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: type === 'pointerdown' ? 1 : 0,
        clientX: 120,
        clientY: 640,
      }));
      for (let index = 0; index < 2; index += 1) {
        fire('pointerdown');
        fire('pointerup');
      }
    })()`);
    await delay(30);
    check(
      (await evaluate(
        "document.querySelectorAll('.summary-page .daily-toggle[aria-expanded=\"true\"]').length",
      )) === 0,
      '总结页双击空白位置可收起当前日期',
    );

    const editFixtureRecords = [
      {
        id: 'record-a',
        startTime: '2026-12-26T08:30',
        endTime: '2026-12-26T09:00',
        activity: '记录 A',
        detail: '记录做法 A',
        durationMinutes: 30,
        createdAt: '2026-12-26T09:01:00.000Z',
      },
      {
        id: 'record-b',
        startTime: '2026-12-26T10:30',
        endTime: '2026-12-26T11:00',
        activity: '记录 B',
        detail: '记录做法 B',
        durationMinutes: 30,
        createdAt: '2026-12-26T11:01:00.000Z',
      },
      {
        id: 'record-unmatched',
        startTime: '2026-12-26T07:30',
        endTime: '2026-12-26T07:50',
        activity: '较早记录',
        detail: '',
        durationMinutes: 20,
        createdAt: '2026-12-26T07:51:00.000Z',
      },
    ];
    const editFixturePlans = [
      {
        date: '2026-12-26',
        updatedAt: '2026-12-26T06:00:00.000Z',
        items: [
          {
            id: 'plan-a',
            startTime: '08:00',
            endTime: '09:00',
            activity: '计划 A',
            detail: '计划做法 A',
          },
          {
            id: 'plan-b',
            startTime: '10:00',
            endTime: '11:00',
            activity: '计划 B',
            detail: '计划做法 B',
          },
        ],
      },
    ];

    async function setSummaryData(records, plans) {
      await evaluate(`(() => {
        localStorage.setItem('timebook.records.v1', ${JSON.stringify(
          JSON.stringify(records),
        )});
        localStorage.setItem('timebook.plans.v1', ${JSON.stringify(
          JSON.stringify(plans),
        )});
        location.hash = '#/summary';
      })()`);
      await reload();
      await waitFor(
        "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日总结'",
        '未进入总结数据测试页',
      );
    }

    async function openSummaryDay(date) {
      await evaluate(`document.querySelector('[data-date-toggle="${date}"]')?.click()`);
      await waitFor(
        `document.querySelector('.summary-page .daily-toggle[aria-expanded="true"]')?.dataset.dateToggle === '${date}'`,
        `每日总结未展开 ${date}`,
      );
    }

    async function fillSummaryEditor(draft) {
      await evaluate(`(() => {
        const sheet = document.querySelector('.habit-sheet');
        const setInput = (input, value) => {
          const prototype = input instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, value);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        };
        const dates = sheet.querySelectorAll('input[type="date"]');
        [...dates].forEach((input, index) => setInput(
          input,
          index === 0
            ? ${JSON.stringify(draft.date)}
            : ${JSON.stringify(draft.endDate ?? draft.date)},
        ));
        const times = sheet.querySelectorAll('input[type="time"]');
        setInput(times[0], ${JSON.stringify(draft.startTime)});
        setInput(times[1], ${JSON.stringify(draft.endTime)});
        setInput(sheet.querySelector('input[type="text"]'), ${JSON.stringify(draft.activity)});
        setInput(sheet.querySelector('textarea'), ${JSON.stringify(draft.detail)});
      })()`);
      await delay(20);
    }

    const clock = (minutes) =>
      `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    const currentPlanItems = [
      {
        id: 'current-zero',
        startTime: '06:00',
        endTime: '06:00',
        activity: '零时长计划',
        detail: '',
      },
      ...[
        [480, '前一天计划 1'],
        [510, '前一天计划 2'],
        [540, '前一天计划 3'],
        [570, '前一天计划 4'],
        [600, '前一天计划 5'],
        [630, '前一天计划 6'],
      ].map(([start, activity]) => ({
        id: `before-${start}`,
        startTime: clock(start),
        endTime: clock(start + 30),
        activity,
        detail: '',
      })),
      {
        id: 'current-a',
        startTime: '11:00',
        endTime: '13:00',
        activity: '覆盖当前时间',
        detail: '',
      },
      {
        id: 'current-b',
        startTime: '12:00',
        endTime: '12:15',
        activity: '刚好结束',
        detail: '',
      },
      {
        id: 'current-c',
        startTime: '12:15',
        endTime: '12:30',
        activity: '当前计划',
        detail: '',
      },
      ...Array.from({ length: 12 }, (_, index) => {
        const start = 780 + index * 30;
        return {
          id: `after-${index}`,
          startTime: clock(start),
          endTime: clock(start + 30),
          activity: `后续计划 ${index + 1}`,
          detail: '',
        };
      }),
    ];
    await setSummaryData([], [{
      date: '2026-12-25',
      items: currentPlanItems,
      updatedAt: '2026-12-25T00:00:00.000Z',
    }]);
    await evaluate(`(() => {
      const RealDate = window.Date;
      window.__timebookSummaryRealDate = RealDate;
      window.__timebookSummaryNow = new RealDate(2026, 11, 25, 12, 15, 30).getTime();
      window.Date = class extends RealDate {
        constructor(...args) {
          super(...(args.length ? args : [window.__timebookSummaryNow]));
        }
        static now() {
          return window.__timebookSummaryNow;
        }
      };
    })()`);
    await evaluate("document.querySelector('[data-date-toggle=\"2026-12-25\"]').click()");
    await waitFor(`(() => {
      const box = document.querySelector('.summary-page .summary-scroll-box');
      const row = document.querySelector('[data-summary-entry="plan:current-c"]');
      if (!box || !row) return false;
      const boxRect = box.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const center = boxRect.top + box.clientTop + box.clientHeight / 2;
      return Math.abs((rowRect.top + rowRect.bottom) / 2 - center) <= 2;
    })()`, '当前计划未自动滚动到总结区域中间');
    const currentPlanLayout = await evaluate(`(() => {
      const box = document.querySelector('.summary-page .summary-scroll-box');
      const row = document.querySelector('[data-summary-entry="plan:current-c"]');
      const selected = [...document.querySelectorAll('.summary-page .daily-table__plan-row.is-current-plan')];
      return {
        selectedCount: selected.length,
        selectedKey: selected[0]?.dataset.summaryEntry,
        ariaCurrent: row?.getAttribute('aria-current'),
        background: getComputedStyle(row.cells[0]).backgroundColor,
        scrollTop: box.scrollTop,
        focusedRow: document.activeElement === row,
      };
    })()`);
    check(
      currentPlanLayout.selectedCount === 1 &&
        currentPlanLayout.selectedKey === 'plan:current-c' &&
        currentPlanLayout.ariaCurrent === 'time' &&
        currentPlanLayout.background === 'rgb(245, 233, 225)' &&
        currentPlanLayout.scrollTop > 0 &&
        !currentPlanLayout.focusedRow,
      '展开今天的计划时选中开始时间最晚的当前事项，暖色标记并滚动到中间',
    );

    await evaluate(`(() => {
      window.__timebookSummaryNow =
        new window.__timebookSummaryRealDate(2026, 11, 25, 13, 0, 30).getTime();
    })()`);
    await delay(120);
    const selectionAfterClockChange = await evaluate(
      "document.querySelector('.summary-page .daily-table__plan-row.is-current-plan')?.dataset.summaryEntry",
    );
    await evaluate("document.querySelector('[data-date-toggle=\"2026-12-25\"]').click()");
    await waitFor(
      "document.querySelectorAll('.summary-page .daily-toggle[aria-expanded=\"true\"]').length === 0",
      '当前计划所在日期未收起',
    );
    const afterCollapseScroll = await evaluate(
      "document.querySelector('.summary-page .summary-scroll-box').scrollTop",
    );
    await evaluate(`(() => {
      window.__timebookSummaryNow =
        new window.__timebookSummaryRealDate(2026, 11, 25, 7, 0, 30).getTime();
      document.querySelector('[data-date-toggle="2026-12-25"]').click();
    })()`);
    await waitFor(
      "document.querySelectorAll('.summary-page .daily-toggle[aria-expanded=\"true\"]').length === 1",
      '今天计划未重新展开',
    );
    await delay(120);
    const noMatchState = await evaluate(`({
      selected: document.querySelectorAll('.summary-page .is-current-plan').length,
      scrollTop: document.querySelector('.summary-page .summary-scroll-box').scrollTop,
    })`);
    await evaluate("document.querySelector('[data-date-toggle=\"2026-12-25\"]').click()");
    await evaluate(`(() => {
      window.__timebookSummaryNow =
        new window.__timebookSummaryRealDate(2026, 11, 25, 6, 0, 30).getTime();
      document.querySelector('[data-date-toggle="2026-12-25"]').click();
    })()`);
    await waitFor(
      "document.querySelector('.summary-page .is-current-plan')?.dataset.summaryEntry === 'plan:current-zero'",
      '零时长计划未在开始分钟被选中',
    );
    const zeroDurationSelected = await evaluate(
      "document.querySelector('.summary-page .is-current-plan')?.dataset.summaryEntry",
    );
    await evaluate("document.querySelector('[data-date-toggle=\"2026-12-25\"]').click()");
    await evaluate(`(() => {
      window.__timebookSummaryNow =
        new window.__timebookSummaryRealDate(2026, 11, 25, 13, 0, 30).getTime();
      document.querySelector('[data-date-toggle="2026-12-25"]').click();
    })()`);
    await waitFor(
      "document.querySelector('.summary-page .is-current-plan')?.dataset.summaryEntry === 'plan:after-0'",
      '重新展开时未按新时间选择当前计划',
    );
    await evaluate("location.hash = '#/plans'");
    await waitFor(
      "document.querySelector('.page-panel[data-active=\"true\"] h1')?.textContent === '每日计划'",
      '未离开总结页',
    );
    const clearedAfterLeave = await evaluate(
      "document.querySelectorAll('.summary-page .is-current-plan').length",
    );
    await evaluate(`(() => {
      window.Date = window.__timebookSummaryRealDate;
      delete window.__timebookSummaryRealDate;
      delete window.__timebookSummaryNow;
    })()`);
    check(
      selectionAfterClockChange === 'plan:current-c' &&
        noMatchState.selected === 0 &&
        Math.abs(noMatchState.scrollTop - afterCollapseScroll) <= 1 &&
        zeroDurationSelected === 'plan:current-zero' &&
        clearedAfterLeave === 0,
      '当前计划只在展开时判定一次，无匹配不滚动，收起或离开后清除',
    );

    await setSummaryData(editFixtureRecords, editFixturePlans);
    await openSummaryDay('2026-12-26');
    const matchedBeforeEdit = await evaluate(`({
      planRows: document.querySelectorAll('.summary-page .daily-table__plan-row.is-interactive').length,
      recordARows: document.querySelectorAll('[data-summary-entry="record:record-a"]').length,
      recordBRows: document.querySelectorAll('[data-summary-entry="record:record-b"]').length,
      unmatchedRows: document.querySelectorAll('[data-summary-entry="record:record-unmatched"]').length,
    })`);
    check(
      matchedBeforeEdit.planRows === 2 &&
        matchedBeforeEdit.recordARows === 1 &&
        matchedBeforeEdit.recordBRows === 1 &&
        matchedBeforeEdit.unmatchedRows === 1,
      '总结中的计划和记录均可交互，每条记录只出现一次',
    );

    await evaluate("document.querySelector('[data-summary-entry=\"plan:plan-a\"]')?.click()");
    await waitFor(
      "Boolean(document.querySelector('.habit-sheet[aria-label=\"编辑计划事项\"]'))",
      '点击计划事项后未打开编辑弹层',
    );
    const summaryEditorLayout = await evaluate(`(() => {
      const sheet = document.querySelector('.habit-sheet');
      const dateInput = sheet.querySelector('input[type="date"]');
      const times = [...sheet.querySelectorAll('.summary-edit-times input[type="time"]')];
      const timerTime = document.querySelector('.timer-page #start-time');
      const sheetBox = sheet.getBoundingClientRect();
      const dateBox = dateInput.getBoundingClientRect();
      const dateStyle = getComputedStyle(dateInput);
      const sheetStyle = getComputedStyle(sheet);
      const formStyle = getComputedStyle(sheet.querySelector('.habit-sheet__form'));
      const headerStyle = getComputedStyle(sheet.querySelector('.summary-edit-header'));
      const detailStyle = getComputedStyle(sheet.querySelector('.habit-sheet__detail'));
      const style = (element) => {
        const value = getComputedStyle(element);
        return {
          family: value.fontFamily,
          size: value.fontSize,
          weight: value.fontWeight,
          stretch: value.fontStretch,
          numeric: value.fontVariantNumeric,
          spacing: value.letterSpacing,
          lineHeight: value.lineHeight,
          textAlign: value.textAlign,
          display: value.display,
          alignItems: value.alignItems,
          justifyContent: value.justifyContent,
        };
      };
      return {
        sheetFocused: document.activeElement === sheet,
        dateFocused: document.activeElement === dateInput,
        accessibleName: sheet.getAttribute('aria-label'),
        visibleLabelCount: [...sheet.querySelectorAll('label')]
          .filter((label) => !label.classList.contains('sr-only')).length,
        headingCount: sheet.querySelectorAll('h2, h3').length,
        centered:
          Math.abs((sheetBox.left + sheetBox.right) / 2 - window.innerWidth / 2) <= 1 &&
          Math.abs((sheetBox.top + sheetBox.bottom) / 2 - window.innerHeight / 2) <= 1 &&
          sheetBox.top >= 0 &&
          sheetBox.bottom <= window.innerHeight,
        backgroundMatchesPage:
          sheetStyle.backgroundColor ===
          getComputedStyle(document.body).backgroundColor,
        compactPadding:
          sheetStyle.paddingTop === '14px' &&
          sheetStyle.paddingBottom === '14px',
        compactFormGap: formStyle.rowGap === '12px',
        headerOutOfFlow: headerStyle.position === 'absolute',
        detailMinHeight: Number.parseFloat(detailStyle.minHeight),
        animationName: sheetStyle.animationName,
        animationDuration: sheetStyle.animationDuration,
        dateContained:
          dateBox.left >= sheetBox.left &&
          dateBox.right <= sheetBox.right &&
          dateInput.scrollWidth <= dateInput.clientWidth &&
          sheet.scrollWidth <= sheet.clientWidth,
        dateWeight: dateStyle.fontWeight,
        dateAlign: dateStyle.textAlign,
        dateBorderWidth: dateStyle.borderTopWidth,
        dateBackground: dateStyle.backgroundColor,
        dateShadow: dateStyle.boxShadow,
        timeStyles: times.map(style),
        timerTimeStyle: style(timerTime),
      };
    })()`);
    check(
      summaryEditorLayout.sheetFocused &&
        !summaryEditorLayout.dateFocused &&
        summaryEditorLayout.accessibleName === '编辑计划事项' &&
        summaryEditorLayout.visibleLabelCount === 0 &&
        summaryEditorLayout.headingCount === 0 &&
        summaryEditorLayout.centered &&
        summaryEditorLayout.backgroundMatchesPage &&
        summaryEditorLayout.compactPadding &&
        summaryEditorLayout.compactFormGap &&
        summaryEditorLayout.headerOutOfFlow &&
        summaryEditorLayout.detailMinHeight <= 72 &&
        summaryEditorLayout.animationName === 'summary-edit-pop-in' &&
        summaryEditorLayout.animationDuration === '0.18s' &&
        summaryEditorLayout.dateContained &&
        Number(summaryEditorLayout.dateWeight) >= 700 &&
        summaryEditorLayout.dateAlign === 'center' &&
        summaryEditorLayout.dateBorderWidth === '0px' &&
        summaryEditorLayout.dateBackground === 'rgba(0, 0, 0, 0)' &&
        summaryEditorLayout.dateShadow === 'none',
      '总结编辑居中暖色弹窗收紧上下内边距与字段间距，无可见文字且快速放大进入',
    );
    check(
      summaryEditorLayout.timeStyles.length === 2 &&
        summaryEditorLayout.timeStyles.every((style) =>
          JSON.stringify(style) === JSON.stringify(summaryEditorLayout.timerTimeStyle)) &&
        summaryEditorLayout.timeStyles.every((style) =>
          style.textAlign === 'center' &&
          style.display === 'flex' &&
          style.alignItems === 'center' &&
          style.justifyContent === 'center'),
      '总结编辑时间沿用事项时间字体字号并在输入框内居中',
    );
    await fillSummaryEditor({
      date: '2026-12-27',
      startTime: '08:15',
      endTime: '08:05',
      activity: '计划 A（已编辑）',
      detail: '新的计划做法',
    });
    await evaluate("document.querySelector('.habit-sheet form').requestSubmit()");
    await delay(30);
    const invalidEditError = await evaluate(
      "document.querySelector('.habit-sheet .form-error')?.textContent?.trim()",
    );
    await fillSummaryEditor({
      date: '2026-12-27',
      startTime: '08:15',
      endTime: '09:30',
      activity: '计划 A（已编辑）',
      detail: '新的计划做法',
    });
    await evaluate("document.querySelector('.habit-sheet form').requestSubmit()");
    await delay(25);
    const planClosingState = await evaluate(`(() => {
      const layer = document.querySelector('.summary-edit-layer');
      const dialog = document.querySelector('.summary-edit-dialog');
      const style = dialog ? getComputedStyle(dialog) : null;
      return {
        dialogVisible: Boolean(dialog),
        closing: layer?.classList.contains('is-closing') === true,
        animationName: style?.animationName,
        animationDuration: style?.animationDuration,
      };
    })()`);
    await waitFor("!document.querySelector('.habit-sheet')", '计划编辑保存后弹层未关闭');
    await delay(60);
    const movedPlan = await evaluate(`({
      expanded: document.querySelector('.summary-page .daily-toggle[aria-expanded="true"]')?.dataset.dateToggle,
      plans: JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]'),
      focusedEntry: document.activeElement?.dataset?.summaryEntry,
      activity: document.querySelector('[data-summary-entry="plan:plan-a"] .daily-table__activity')?.textContent?.trim(),
    })`);
    check(
      invalidEditError === '结束时间不能早于开始时间' &&
        movedPlan.expanded === '2026-12-27' &&
        movedPlan.plans.length === 2 &&
        movedPlan.plans.some((plan) => plan.date === '2026-12-26' &&
          plan.items.length === 1 && plan.items[0].id === 'plan-b') &&
        movedPlan.plans.some((plan) => plan.date === '2026-12-27' &&
          plan.items.length === 1 && plan.items[0].id === 'plan-a' &&
          plan.items[0].startTime === '08:15' &&
          plan.items[0].endTime === '09:30' &&
          plan.items[0].detail === '新的计划做法') &&
        movedPlan.activity === '计划 A（已编辑）' &&
        movedPlan.focusedEntry === 'plan:plan-a' &&
        planClosingState.dialogVisible &&
        planClosingState.closing &&
        planClosingState.animationName === 'summary-edit-pop-out' &&
        planClosingState.animationDuration === '0.15s',
      '总结中可校验并编辑计划，关闭前快速缩小再移动并展开目标日期',
    );

    await openSummaryDay('2026-12-26');
    await evaluate("document.querySelector('[data-summary-entry=\"record:record-b\"]')?.click()");
    await waitFor(
      "Boolean(document.querySelector('.habit-sheet[aria-label=\"编辑记录事项\"]'))",
      '点击记录事项后未打开编辑弹层',
    );
    const recordEditorDates = await evaluate(`({
      labels: [...document.querySelectorAll('.summary-edit-record-date > span')]
        .map((node) => node.textContent?.trim()),
      inputs: document.querySelectorAll('.summary-edit-record-date input[type="date"]').length,
    })`);
    check(
      recordEditorDates.inputs === 2 &&
        JSON.stringify(recordEditorDates.labels) ===
          JSON.stringify(['2026年12月26日', '2026年12月26日']),
      '总结与实际的记录编辑分别为开始和结束时间显示日期',
    );
    await fillSummaryEditor({
      date: '2026-12-28',
      endDate: '2026-12-29',
      startTime: '23:30',
      endTime: '00:45',
      activity: '记录 B（已编辑）',
      detail: '新的记录做法',
    });
    await evaluate("document.querySelector('.habit-sheet form').requestSubmit()");
    await waitFor("!document.querySelector('.habit-sheet')", '记录编辑保存后弹层未关闭');
    await delay(60);
    const movedRecord = await evaluate(`({
      expanded: document.querySelector('.summary-page .daily-toggle[aria-expanded="true"]')?.dataset.dateToggle,
      record: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]')
        .find((item) => item.id === 'record-b'),
      occurrences: document.querySelectorAll('[data-summary-entry="record:record-b"]').length,
    })`);
    check(
      movedRecord.expanded === '2026-12-28' &&
        movedRecord.occurrences === 1 &&
        movedRecord.record.startTime === '2026-12-28T23:30' &&
        movedRecord.record.endTime === '2026-12-29T00:45' &&
        movedRecord.record.durationMinutes === 75 &&
        movedRecord.record.activity === '记录 B（已编辑）' &&
        movedRecord.record.detail === '新的记录做法' &&
        movedRecord.record.createdAt === editFixtureRecords[1].createdAt,
      '总结中可编辑跨日记录的开始、结束日期并自动重算时长',
    );

    await openSummaryDay('2026-12-26');
    await evaluate(`(() => {
      const row = document.querySelector('[data-summary-entry="plan:plan-b"]');
      row.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }));
    })()`);
    await waitFor(
      "Boolean(document.querySelector('.habit-sheet[aria-label=\"编辑计划事项\"]'))",
      '键盘操作未打开计划编辑弹层',
    );
    await evaluate(`[...document.querySelectorAll('.habit-sheet button')]
      .find((button) => button.textContent?.trim() === '删除').click()`);
    await waitFor(
      "Boolean(document.querySelector('.confirm-dialog'))",
      '删除计划前未出现确认弹窗',
    );
    await evaluate("document.querySelector('.confirm-dialog__confirm').click()");
    await waitFor(
      "!document.querySelector('.habit-sheet')",
      '确认删除后总结编辑弹窗未关闭',
    );
    const afterSummaryPlanDelete = await evaluate(`({
      plans: JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]'),
      sheetClosed: !document.querySelector('.habit-sheet'),
      confirmClosed: !document.querySelector('.confirm-dialog'),
      sourceStillExists: Boolean(document.querySelector('[data-date-toggle="2026-12-26"]')),
    })`);
    check(
      afterSummaryPlanDelete.sheetClosed &&
        afterSummaryPlanDelete.confirmClosed &&
        afterSummaryPlanDelete.sourceStillExists &&
        afterSummaryPlanDelete.plans.length === 1 &&
        afterSummaryPlanDelete.plans[0].date === '2026-12-27',
      '总结中可确认删除计划事项，空日计划被移除但同日期记录仍保留',
    );

    await setSummaryData(editFixtureRecords, editFixturePlans);
    await evaluate("location.hash = '#/actual'");
    await delay(340);
    await evaluate(
      "document.querySelector('.actual-page [data-date-toggle=\"2026-12-26\"]').click()",
    );
    await waitFor(
      "document.querySelector('.actual-page .daily-toggle[aria-expanded=\"true\"]')?.dataset.dateToggle === '2026-12-26'",
      '实际页未展开记录日期',
    );
    await evaluate(
      "document.querySelector('.actual-page [data-summary-entry=\"record:record-a\"]').click()",
    );
    await waitFor(
      "Boolean(document.querySelector('.habit-sheet[aria-label=\"编辑记录事项\"]'))",
      '实际页点击记录后未打开编辑弹层',
    );
    await fillSummaryEditor({
      date: '2026-12-29',
      endDate: '2026-12-30',
      startTime: '23:10',
      endTime: '01:20',
      activity: '实际页跨日记录',
      detail: '在实际页保存',
    });
    await evaluate("document.querySelector('.habit-sheet form').requestSubmit()");
    await waitFor("!document.querySelector('.habit-sheet')", '实际页记录编辑保存后弹层未关闭');
    await delay(50);
    const actualEdited = await evaluate(`({
      expanded: document.querySelector('.actual-page .daily-toggle[aria-expanded="true"]')?.dataset.dateToggle,
      rows: document.querySelectorAll('.actual-page .daily-table__record-row').length,
      activity: document.querySelector('.actual-page .daily-table__activity')?.textContent?.trim(),
      stored: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]')
        .find((item) => item.id === 'record-a'),
    })`);
    check(
      actualEdited.expanded === '2026-12-29' &&
        actualEdited.rows === 1 &&
        actualEdited.activity === '实际页跨日记录' &&
        actualEdited.stored?.startTime === '2026-12-29T23:10' &&
        actualEdited.stored?.endTime === '2026-12-30T01:20' &&
        actualEdited.stored?.durationMinutes === 130,
      '实际页可编辑并保存跨日记录，移动后日期与唯一记录同步更新',
    );

    await setSummaryData(editFixtureRecords, editFixturePlans);
    const exportSummaryFiles = await evaluate(`(async () => {
      const originalCreate = URL.createObjectURL;
      const originalRevoke = URL.revokeObjectURL;
      const originalClick = HTMLAnchorElement.prototype.click;
      let lastBlob;
      let lastDownload;
      URL.createObjectURL = (blob) => {
        lastBlob = blob;
        return 'blob:timebook-summary';
      };
      URL.revokeObjectURL = () => {};
      HTMLAnchorElement.prototype.click = function click() {
        lastDownload = this.download;
      };
      const output = {};
      const trigger = document.querySelector('.record-transfer-trigger');
      for (const [format, label] of [
        ['md', 'Markdown'],
        ['txt', 'Text'],
        ['html', 'HTML'],
        ['json', 'JSON'],
      ]) {
        trigger.click();
        await new Promise((resolve) => setTimeout(resolve, 30));
        document.querySelector(
          \`.record-transfer-format[data-export-format="\${format}"]\`,
        ).click();
        output[label] = {
          filename: lastDownload,
          content: await lastBlob.text(),
        };
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      HTMLAnchorElement.prototype.click = originalClick;
      return output;
    })()`);
    const dailyBackup = JSON.parse(exportSummaryFiles.JSON.content);
    check(
      dailyBackup.schema === 'timebook.daily-summaries' &&
        dailyBackup.days.length === 1 &&
        dailyBackup.days[0].plan.items.length === 2 &&
        dailyBackup.days[0].records.length === 3 &&
        exportSummaryFiles.Markdown.content.includes('计划 A') &&
        exportSummaryFiles.Markdown.content.includes('记录 A') &&
        exportSummaryFiles.Text.content.includes('计划 B') &&
        exportSummaryFiles.Text.content.includes('记录 B') &&
        exportSummaryFiles.HTML.content.includes('summary-table--plan') &&
        exportSummaryFiles.HTML.content.includes('summary-table--record'),
      '四格式导出均以每日表同时包含计划与记录且每项只出现一次',
    );

    const roundTripCases = [
      ['json', 'JSON', 'application/json'],
      ['md', 'Markdown', 'text/markdown'],
      ['txt', 'Text', 'text/plain'],
      ['html', 'HTML', 'text/html'],
    ];
    for (const [extension, outputKey, mimeType] of roundTripCases) {
      await setSummaryData([], []);
      const message = await importRecordsFile(
        `roundtrip.${extension}`,
        exportSummaryFiles[outputKey].content,
        mimeType,
      );
      const roundTripState = await evaluate(`({
        plans: JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]'),
        records: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]'),
      })`);
      check(
        message === '已导入 1 份日表，2项计划、3条记录' &&
          roundTripState.plans.length === 1 &&
          roundTripState.plans[0].items.length === 2 &&
          roundTripState.records.length === 3 &&
          (extension === 'json'
            ? roundTripState.plans[0].items[0].id === 'plan-a' &&
              roundTripState.records.some((record) => record.id === 'record-a')
            : roundTripState.plans[0].items.every((item) =>
                item.id.startsWith('import-plan-')) &&
              roundTripState.records.every((record) =>
                record.id.startsWith('import-'))),
        `${extension} 每日总结表可完整往返导入计划和记录`,
      );
      if (extension === 'json') {
        const duplicateMessage = await importRecordsFile(
          'roundtrip-duplicate.json',
          exportSummaryFiles[outputKey].content,
          mimeType,
        );
        check(
          duplicateMessage ===
            '未导入新数据，跳过 2 项重复计划、3 条重复记录',
          '每日总结表重复导入时同时跳过重复计划和记录',
        );
      }
    }

    const appendBackup = structuredClone(dailyBackup);
    const originalPlanA = appendBackup.days[0].plan.items[0];
    const originalRecordA = appendBackup.days[0].records
      .find((record) => record.activity === '记录 A');
    appendBackup.days[0].plan.items = [
      originalPlanA,
      {
        id: 'plan-c',
        startTime: '13:00',
        endTime: '14:00',
        activity: '计划 C',
        detail: '计划做法 C',
      },
    ];
    appendBackup.days[0].records = [
      originalRecordA,
      {
        id: 'record-c',
        startTime: '2026-12-26T13:00',
        endTime: '2026-12-26T13:30',
        activity: '记录 C',
        detail: '记录做法 C',
        durationMinutes: 30,
        createdAt: '2026-12-26T13:31:00.000Z',
      },
    ];
    await setSummaryData(editFixtureRecords, editFixturePlans);
    const appendMessage = await importRecordsFile(
      'same-day-append.json',
      JSON.stringify(appendBackup),
      'application/json',
    );
    const appended = await evaluate(`({
      plan: JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]')
        .find((item) => item.date === '2026-12-26'),
      records: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]'),
    })`);
    check(
      appendMessage ===
        '已导入 1 份日表，1项计划、1条记录，跳过 1 项重复计划、1 条重复记录' &&
        appended.plan.items.length === 3 &&
        appended.plan.items[0].id === 'plan-a' &&
        appended.plan.items[1].id === 'plan-b' &&
        appended.plan.items[2].id === 'plan-c' &&
        appended.records.length === 4 &&
        appended.records.filter((record) => record.activity === '记录 C').length === 1,
      '同一天已有计划时仅追加不重复计划，并保留本地顺序',
    );

    await setSummaryData(editFixtureRecords, editFixturePlans);
    await evaluate(`(() => {
      window.__timebookOriginalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function setItem(key, value) {
        if (key === 'timebook.plans.v1') {
          throw new DOMException('blocked', 'QuotaExceededError');
        }
        return window.__timebookOriginalSetItem.call(this, key, value);
      };
    })()`);
    const atomicFailureMessage = await importRecordsFile(
      'plan-storage-failure.json',
      JSON.stringify(appendBackup),
      'application/json',
    );
    const atomicFailureState = await evaluate(`(() => {
      const state = {
        records: JSON.parse(localStorage.getItem('timebook.records.v1') || '[]').length,
        plans: JSON.parse(localStorage.getItem('timebook.plans.v1') || '[]')
          .flatMap((plan) => plan.items).length,
        dialogOpen: Boolean(document.querySelector('.record-transfer-dialog')),
        summaryButtons: document.querySelectorAll('.summary-page .daily-toggle').length,
      };
      Storage.prototype.setItem = window.__timebookOriginalSetItem;
      delete window.__timebookOriginalSetItem;
      return state;
    })()`);
    check(
      atomicFailureMessage === '导入失败，浏览器存储空间不可用或已满' &&
        atomicFailureState.records === 3 &&
        atomicFailureState.plans === 2 &&
        atomicFailureState.dialogOpen &&
        atomicFailureState.summaryButtons === 1,
      '计划存储失败时回滚已写入记录且不修改当前总结',
    );

    await delay(150);
    check(browserErrors.length === 0, '页面运行期间无控制台错误或未捕获异常');
    if (browserErrors.length > 0) {
      throw new Error(`浏览器错误：\n${browserErrors.join('\n')}`);
    }

    console.log(`\n通过 ${checks.length} 项端到端检查。`);
    page.close();
  } finally {
    if (client) {
      try {
        await client.send('Browser.close');
      } catch {
        // The browser may already be closing.
      }
      client.close();
    }
    browser.kill();
    server.kill();
  }
}

run().catch((error) => {
  console.error(`\n端到端检查失败：${error.message}`);
  process.exitCode = 1;
});
