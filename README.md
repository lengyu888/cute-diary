# ✨ 小可爱日记本 ✨

一款日系手账风（米白格纹纸 + 和纸胶带 + 拍立得相片 + 螺旋装订感）的纯前端私密日记本，零后端、零构建依赖，已部署到 **GitHub Pages** 并支持 **PWA** 离线安装。

- **在线访问**：https://lengyu888.github.io/cute-diary/
- **使用说明**：打开页面后点击右上角 **`?`** 按钮即可随时查看完整使用指南。

> 🔒 **隐私说明**：GitHub Pages 仅托管前端页面代码，你的日记正文、照片和视频**全部保存在你自己的设备本地**（IndexedDB），绝不会上传到服务器或 GitHub 仓库。`.gitignore` 已自动排除本地备份文件 `*.json`。

## 主要升级与修复

- **首次启动即开写**：不再强制弹窗选择已有文件；主存储切换为 `IndexedDB`（原生 `Blob` 存储照片/视频，告别 Base64 膨胀与卡顿）。
- **兼容旧版备份**：可在「备份 → 导入备份文件」中直接导入原 `dairy.html` 导出的 `diary_data.json`，照片与视频会自动迁移至本地数据库。
- **视频压缩保留音轨**：默认原画保存视频；同时提供「大视频自动压缩（≥15MB）」开关和单视频「压缩」按钮，使用 `AudioContext.createMediaElementSource` 合并音轨并静音编码（无外放），支持编码格式自动探测与取消。
- **多文件串行上传队列**：彻底重构上传逻辑，将 `<input type="file">` 与进度 UI 解耦，多视频依次排队处理、独立进度条、支持取消与失败重试。
- **同文件可重复选择**：每次选完文件立刻清空 `input.value`，同一张图或视频可反复选择。
- **可选本地文件自动同步**：在 Chrome / Edge 中可将备份文件句柄持久化至 IndexedDB，支持权限恢复与保存后自动写入。
- **日系手账风前端升级**：
  - 草莓牛奶点阵桌布背景 + 实体螺旋装订手账本 + 米白方格内页
  - 精简单行顶栏（统计信息融入标题下方），首屏直达日记时间线
  - Hobonichi 式年月分组时间线、大号衬线日戳、交替色和纸胶带、微倾拍立得相片
  - 横线信纸风格编辑器、标签胶囊、拖拽上传、未保存离开提醒
  - 内置 `?` 使用说明弹窗、自定义确认弹窗与 Toast（零原生 `alert`/`confirm`/`prompt`）
  - 灯箱支持左右切换与快捷键（`←` / `→` / `Esc`），完整 HTML 转义防 XSS
- **PWA 离线支持**：内置 `manifest.json` 和 `sw.js`，可添加到手机/电脑桌面并离线打开。

## 目录结构

```text
├── index.html          # 新版主入口（GitHub Pages 默认入口）
├── styles.css          # 可爱风主题样式与响应式布局
├── manifest.json       # PWA 清单
├── sw.js               # Service Worker 离线缓存
├── icons/icon.svg      # 应用图标
├── js/
│   ├── constants.js    # 表情/天气配置、格式化、转义与转换工具
│   ├── storage.js      # IndexedDB 存储、新旧 JSON 导入导出与文件同步
│   ├── media.js        # 缩略图、ObjectURL 管理与保留音轨的视频压缩
│   └── app.js          # 主状态、视图渲染、上传队列与交互逻辑
├── dairy.html          # 原始单文件版本（保留作历史参考）
├── .gitignore          # 排除本地隐私备份文件
└── README.md
```

## 本地预览

因为使用了原生 ES Modules（`<script type="module">`），请通过本地静态服务器打开（不要直接双击 `index.html` 的 `file://`）：

```bash
# 任意一种方式即可
npx serve .
# 或 Python
python -m http.server 8080
```

然后浏览器访问 `http://localhost:8080`。

## 部署到 GitHub Pages

1. 在 GitHub 上新建一个仓库（例如 `cute-diary`）。
2. 提交并推送代码到 `main` 分支：
   ```bash
   git add .
   git commit -m "Upgrade cute diary for GitHub Pages and fix upload/video bugs"
   git remote add origin https://github.com/<你的用户名>/<仓库名>.git
   git push -u origin main
   ```
3. 打开仓库的 **Settings → Pages**：
   - Source 选择 **Deploy from a branch**
   - Branch 选择 `main` / `/ (root)`，点击 **Save**
4. 等待约 1 分钟，访问 `https://<你的用户名>.github.io/<仓库名>/` 即可使用。
