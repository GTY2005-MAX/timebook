# 计时本

计时本是一个纯前端的轻量时间记录网站：选择开始与结束时间，写下做了什么，再回到记录页查看或导出。无需注册或登录，所有数据只保存在当前浏览器的 `localStorage` 中，不会发送到服务器。

## 线上地址

- 网站：<https://timebook-eop.pages.dev>
- 源码：<https://github.com/GTY2005-MAX/timebook>
- 托管：Cloudflare Pages
- 自动部署：推送到 `main` 分支后，Cloudflare Pages 会执行 `npm run build` 并发布 `dist/`

## 功能

- 实时计算起止时间之间的总时长，并拦截早于开始时间的结束时间
- 当前日期自动匹配当天并显示为中文年月日，点击日期可手动调整；计时只需填写起止时分
- “做了什么事情”和“具体做法”支持自由输入，也可点击常做事项按钮同时填入
- 管理常做事项：新增、编辑事项名称与默认具体做法、去重和确认删除
- 独立“计划”页面：按日期逐行编写时间、事项和具体做法，自动追加空行，并拥有与事项页分开的常用事项库
- 计划保存后自动进入总结页，与匹配的时间记录按“上计划、下记录”的实线分组合并展示
- 按开始时间倒序查看全部记录，支持确认删除
- 每日总结按日期生成手风琴按钮，分别显示计划与记录数量，展开后以连续边框的两列表格查看计划、匹配记录及下方视觉居中的纯时长
- 页面固定在视口内，常做事项、记录与每日总结分别在独立的大框中上下滚动
- 支持横向跟手滑动切换页面，并保护输入区点击和纵向滚动
- 导出全部记录为 Markdown、Text、独立 HTML 或可再次导入的 JSON 备份
- 导入 JSON 备份及旧版 Markdown、Text、HTML 文件，自动合并去重并同步到每日总结
- 页面右上角提供统一的“导入与导出”入口，通过居中弹窗选择四种导出格式或导入记录
- 移动端优先的响应式界面，桌面端内容居中，最大阅读宽度约 760px
- 自定义暖色“记事本＋时钟”书签图标与 Web App Manifest
- 使用 `HashRouter`，静态托管刷新页面不会出现 404
- 不加载外部字体、图片、图表或重型 UI/日期库

## 技术栈

- React 18
- Vite 8
- TypeScript
- React Router 7（`HashRouter`）
- 原生 CSS 与 CSS 变量

## 本地运行

需要 Node.js 20.19 或更高版本（推荐 Node.js 22 LTS）。

```bash
npm install
npm run dev
```

开发服务器启动后，打开终端显示的本地地址即可。

```bash
# 类型检查
npm run typecheck

# 生产构建，产物输出到 dist/
npm run build

# 本地预览生产构建
npm run preview

# 可选：先用真实无头 Chrome/Edge 跑完整端到端检查（需先 build）
npm run test:e2e
```

端到端脚本会自动查找本机 Chrome、Edge 或 Chromium；也可通过 `BROWSER_PATH` 指定浏览器路径。该项检查推荐在 Node.js 22 及以上版本运行。

## 静态部署

当前线上版本使用 Cloudflare Pages。仓库同时保留 Vercel、Netlify 和 GitHub Pages 的可选配置；构建产物全部位于 `dist/`，不需要任何服务端运行时。

### Cloudflare Pages（当前生产部署）

1. GitHub 仓库：<https://github.com/GTY2005-MAX/timebook>
2. 生产分支：`main`
3. 构建命令：`npm run build`
4. 构建输出目录：`dist`
5. 根目录：`/`
6. 框架预设：React (Vite)

推送到 `main` 后会自动触发生产部署，当前地址为 <https://timebook-eop.pages.dev>。`public/_redirects` 会随构建复制到 `dist/`，用于静态路由回退。

### Vercel（可选，约 3 分钟）

1. 把本项目推送到 GitHub、GitLab 或 Bitbucket。
2. 登录 [Vercel](https://vercel.com/new)，选择 **Add New → Project** 并导入仓库。
3. Vercel 会读取 `vercel.json`，确认 Build Command 为 `npm run build`、Output Directory 为 `dist`。
4. 点击 **Deploy**，完成后即可获得 `https://…vercel.app` 公网地址。

也可以安装 Vercel CLI 后在项目根目录执行 `npx vercel --prod`。

### Netlify（约 3 分钟）

**连接 Git 仓库：** 登录 [Netlify](https://app.netlify.com/start)，选择 **Add new site → Import an existing project**，导入仓库。`netlify.toml` 已配置：

- Build command：`npm run build`
- Publish directory：`dist`

点击部署后会获得 `https://…netlify.app` 公网地址。

**不上传 Git 的快捷方式：** 在本机运行 `npm run build`，打开 [Netlify Drop](https://app.netlify.com/drop)，把生成的整个 `dist/` 文件夹拖入页面即可。

### GitHub Pages（可选，手动触发）

1. 把项目推送到 GitHub 仓库的 `main` 分支。
2. 打开仓库 **Settings → Pages**，把 **Build and deployment → Source** 设为 **GitHub Actions**。
3. 在 **Actions** 页面手动运行 `Deploy to GitHub Pages`；为避免与 Cloudflare Pages 重复部署，该工作流不会在推送时自动触发。
4. 部署结束后，在 Pages 设置或 Actions 日志中查看 `https://<用户名>.github.io/<仓库名>/` 地址。

Vite 使用相对资源路径，并且路由位于 `#` 后，因此仓库部署在子路径下也能正常访问。

## 备份、导入与手机保存

记录页的 **Markdown / Text / HTML / JSON** 按钮会把全部记录按当前展示顺序导出，文件名示例：

```text
timebook-records-2026-03-14.md
timebook-records-2026-03-14.txt
timebook-records-2026-03-14.html
timebook-backup-2026-03-14.json
```

“导入记录”可读取新版 JSON 备份，也可读取本应用之前导出的 Markdown、Text 和 HTML 文件。导入不会清空当前记录：同一条记录会自动跳过，新记录会追加到记录页和每日总结。

下载通过浏览器原生的 `Blob`、`URL.createObjectURL` 与 `<a download>` 完成：

- Android Chrome、桌面 Chrome/Edge/Firefox/Safari 通常会直接保存到“下载”目录。
- iOS/iPadOS Safari 可能在新标签页中打开文件，或询问保存位置。此时点击 **分享 → 存储到文件**（或“存储到‘文件’”），再选择“下载”或 iCloud 云盘中的目录。
- 如果浏览器已经下载但找不到文件，请在系统“文件”应用的“下载”目录中查找。
- 导出的 HTML 是带 UTF-8 声明和内联样式的完整独立文档，不依赖本站，可离线直接打开。

## 数据存储与容错

- 记录：`timebook.records.v1`
- 常做事项：`timebook.habits.v1`
- 每日计划：`timebook.plans.v1`
- 计划页常用事项：`timebook.planHabits.v1`
- 首次打开时同步从 `localStorage` 读取；内容不是有效 JSON 或不是数组时回退为空数组。
- 删除常做事项只删除选项，不会改动当前输入或历史记录中已经保存的事项名称与具体做法。
- 旧版常做事项缺少 `detail` 字段时自动按空字符串读取，不会丢失已有事项。
- 清除浏览器站点数据、使用无痕窗口或更换浏览器后，记录不会跨环境同步。
- 如浏览器禁用或写满 `localStorage`，页面仍可操作，但新数据无法持久保存；导入功能会直接提示失败且不会修改当前列表，请改用允许站点存储的普通窗口。

## 项目结构

```text
src/
  components/
    RecordTransferControl.tsx  # 全局导入与导出入口及居中弹窗
    HabitTemplatePicker.tsx    # 可复用的模板按钮与新增/编辑弹层
    ConfirmDialog.tsx           # 未保存计划的离开确认
  context.tsx        # 全局记录与事项状态
  lib/
    export.ts        # Markdown、Text、HTML、JSON 备份生成与下载
    import.ts        # 四格式解析、内容指纹与合并去重
    storage.ts       # localStorage 读取、校验与写入
    time.ts          # 原生 Date 时间计算与格式化
  pages/
    TimerPage.tsx    # /
    PlanPage.tsx     # /plans
    HabitsPage.tsx   # /habits
    RecordsPage.tsx  # /records
    DailySummaryPage.tsx  # /summary
  App.tsx            # 导航、HashRouter 页面
  styles.css         # 响应式视觉样式与设计变量
scripts/
  e2e-smoke.mjs      # 使用本机 Chromium 浏览器的端到端冒烟检查
```

## 部署检查清单

1. `npm ci` 成功。
2. `npm run typecheck` 成功。
3. `npm run build` 成功并生成 `dist/index.html`。
4. 用 HTTPS 公网地址打开 `/#/`、`/#/habits`、`/#/records`、`/#/summary`。
5. 手机切到蜂窝网络访问同一公网地址，新增事项、记录并测试一次导出。
