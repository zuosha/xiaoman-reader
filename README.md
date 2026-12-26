# 小满阅读器（Xiaoman Reader）

一个简洁的本地电子书阅读器，支持 **txt / epub / pdf**，书籍、阅读进度、书签和划线全部存在本地（IndexedDB），不上传任何服务器。同一套代码既能在浏览器里跑，也能通过 Capacitor 打包成安卓 App、通过 Electron 打包成 Windows 桌面版，并可通过 WebDAV 在多端之间同步书架。

## 下载安卓版

到 [Releases](https://github.com/zuosha/xiaoman-reader/releases) 页面下载最新的 `xiaoman-reader-v0.1.0.apk` 即可安装。

> 说明：APK 使用 debug 签名，可以直接安装使用，但没有上架应用商店；安装时系统若提示「未知来源」，允许即可。后续版本覆盖安装前如遇签名不一致，卸载旧版再装（本地书架数据会被清除，请留意）。

## 下载 Windows 版

到 [Releases](https://github.com/zuosha/xiaoman-reader/releases) 页面下载 `XiaomanReader-Setup-0.1.0.exe`，双击安装即可（可自选安装目录，会创建桌面快捷方式）。

> 说明：安装包未做代码签名，首次运行时 Windows SmartScreen 可能弹出提示，点「更多信息 → 仍要运行」即可。

## WebDAV 多端同步

安卓、Windows、网页三端可以共用一个书架：书籍、阅读进度、书签、划线和阅读设置都会同步。数据只存在你自己的网盘里，不经过任何第三方服务器，应用密码也只保存在本机。

以坚果云为例：

1. 注册并登录[坚果云](https://www.jianguoyun.com/)网页版；
2. 进入「账户信息 → 安全选项」，添加第三方应用授权（名称随便填，如「小满阅读器」），生成**应用密码**；
3. 在阅读器书架页点「同步」，服务器地址填 `https://dav.jianguoyun.com/dav/`（已预填），账号填坚果云账号（邮箱），密码填刚生成的应用密码（不是登录密码）；
4. 点「测试连接」确认无误，再点「保存并立即同步」。其他设备重复同样配置即可。

同步方式：打开应用/书籍时自动拉取，阅读进度和标记变化后自动推送（可在同步面板里关掉自动同步）；冲突以每条记录的更新时间为准，最后修改的胜出；删除也会同步，不会被另一端恢复。远程数据放在网盘的 `xiaoman-reader/` 目录下（`library.json` 索引 + `books/` 书籍文件），请勿手动改动。

> 注意：纯网页版受浏览器跨域（CORS）限制，坚果云等服务器可能拦截同步请求；安卓版和 Windows 版不受影响。

## 功能

- **导入**：txt（自动识别「第X章」等标题拆章，兼容 UTF-8 / GBK 编码）、epub（解析目录、作者、封面）、pdf（逐页渲染、页码跳转、目录大纲）
- **书架**：封面、阅读进度、继续阅读、删除书籍
- **目录**：抽屉式目录，点按跳转，上一章 / 下一章跨章衔接
- **四种翻页方式**：上下滚动、平滑翻页、仿真翻页（3D 掀页）、覆盖翻页
  - 分页模式支持点按左右两侧、滑动跟手拖拽、滚轮、方向键、底部上一页 / 下一页与进度滑杆
  - 翻页方式和阅读进度自动保存
- **划线标记**：选中文字弹出工具条，六种颜色（黄 / 绿 / 粉 / 蓝 / 紫 / 橙）× 三种样式（荧光 / 下划线 / 波浪线），可复制选中文字、写批注；点已有标记可改颜色、样式、批注或删除；标记列表可一键跳回原文
- **书签**：任意页加书签并写备注，标记面板里统一管理
- **阅读设置**：字号、行距、字体（默认 / 宋体 / 黑体 / 楷体 / 仿宋 / 圆体，可导入 ttf/otf 字体文件）、四种背景主题（纸黄 / 白 / 米色 / 深色）

## 本地运行

```bash
npm install
npm run dev      # 开发预览
npm run build    # 构建到 dist/
npm run desktop:dev    # 构建并以 Electron 桌面版运行
npm run desktop:build  # 打包 Windows NSIS 安装包（需在 Windows 上执行）
node scripts/test-sync.mjs  # WebDAV 同步合并逻辑自测
```

## 打包安卓 APK

仓库的 GitHub Actions 会在每次推送到 `main` 分支时自动构建安卓 APK（`.github/workflows/build-android.yml`）和 Windows 安装包（`.github/workflows/build-windows.yml`），并发布到同一个 Release。本地手动打包安卓：

```bash
npm run build
npx cap add android
npx cap sync android
cd android && ./gradlew assembleDebug
```

## 技术栈

- [Vite](https://vitejs.dev/) + 原生 JavaScript（无框架）
- [JSZip](https://stuk.github.io/jszip/) 解析 epub
- [PDF.js](https://mozilla.github.io/pdf.js/) 渲染 pdf
- [Capacitor](https://capacitorjs.com/) 打包安卓 App
- [Electron](https://www.electronjs.org/) + electron-builder 打包 Windows 桌面版
- WebDAV 多端同步（坚果云等）
- IndexedDB 本地存储

## License

[MIT](LICENSE) © zuosha

## v0.1.1

- 书架与阅读界面改版（继续阅读卡片、封面网格、可编辑书名/作者）
- 修复顶部按钮被状态栏遮挡、安卓返回键、切后台回来点书无反应
- 打开书籍增加展开动画

## v0.1.2

- 滑动翻页更跟手：滑约 50px 或快速轻扫即可翻页，适合单手操作
- 字体选项扩充（默认/宋体/黑体/楷体/仿宋/圆体，系统字体栈），可导入字体文件；修复字体切换后翻页字体错乱
- 书架左上角同步按钮改为带文字的「⇅ 同步」，已配置时点按立即同步
- Windows 包同步更新至 v0.1.2

## v0.1.3（2026-12-26）

- 修复翻页时目标页字号变小、字体不对、动画结束后才恢复的闪烁问题（仿真/平滑翻页的目标页文字样式被定位样式覆盖）
- WebDAV 同步的应用密码框改为可长按粘贴（不再弹安全键盘），带显示/隐藏切换；账号与服务器框同样可粘贴

## v0.1.4（2026-12-26）

- 修复长段落内部行距过大、看起来像被分成两段的问题：段落为分页拆成的续块不再带段后距，只在真正的段落结尾保留间距
- 修复分页时页底留大块空白的问题：下一段塞不进本页剩余空间时拆开填满本页，余下部分再排到下一页

## v0.1.5（2026-12-26）

- 阅读界面改为沉浸式：正文铺满全屏，上下菜单浮在正文上不再占排版空间；翻页（点按/滑动/滚轮/键盘）时菜单自动隐藏，点按屏幕中间开关菜单
- 修复安卓 WebDAV 同步报错（CapacitorHttp 不支持 PROPFIND/MKCOL 方法）：安卓端改用自带原生插件（OkHttp）发 WebDAV 请求

## v0.1.6（2026-12-26）

- EPUB 脚注/尾注标注可点击跳转：解析时保留书内链接与锚点，点击标注跳到注释处，左下角「返回原处」可回到阅读位置（旧书需重新导入才能获得标注链接）
- 楷体/仿宋/圆体改为开源网络字体按需下载（霞鹜文楷/朱雀仿宋/寒蝉全圆体），解决安卓系统缺字体导致三款显示一样的问题；离线时落回系统字体
