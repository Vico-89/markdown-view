# Markdown View

桌面端 Markdown 编辑器（Electron）。支持纯编辑、双栏、纯预览，左侧可收缩的多文件夹工作区，以及标签页关闭、查找替换等。

当前版本 **1.0.2**。安装包和绿色版见 [Releases](https://github.com/Vico-89/markdown-view/releases/tag/v1.0.2)。

Windows **安装包会在桌面和开始菜单创建「Markdown View」快捷方式**。桌面已有同名快捷方式时会覆盖，不会重复生成。绿色版解压即用，不会写快捷方式。

## 环境

- Node.js **18.18 及以上**（推荐 20 或 21）。本仓库不提交锁定文件，依赖版本以 `package.json` 为准。
- 本机若用 nvm 管理 Node，先切到兼容版本，例如：`nvm use 21`

## 安装与开发

```bash
git clone https://github.com/Vico-89/markdown-view.git
cd markdown-view
npm install
npm run dev
```

`npm run dev` 会同时启动 Vite（默认 `http://localhost:5173`）和 Electron。改渲染进程代码会热更新。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 开发：Vite + Electron |
| `npm run build` | 仅编译渲染进程到 `dist/` |
| `npm start` | 编译后用 Electron 打开（不启动 Vite） |
| `npm run dist` | 按当前系统打包 |
| `npm run dist:win` | Windows：安装包 `.exe` + 绿色版 `.zip` |
| `npm run dist:mac` | macOS：`.dmg` + `.zip`（需在 macOS 上构建） |
| `npm run dist:linux` | Linux：AppImage + `tar.gz`（需在 Linux 上构建） |

打包产物在 `release/`，该目录不会提交。

发版走 **GitHub Releases**（仓库右侧 Releases），不是 GitHub Packages。只有 **推送到 `master`，并且 `package.json` 的 `version` 比这次推送之前更高** 时，Actions 才会打包、打上 `v` 版本标签，并上传安装包和绿色版。其它分支的推送，以及 `master` 上没有升高版本号的提交，都不会发版。

```bash
# package.json 里把 version 升高，例如 1.0.1 -> 1.0.2，然后：
git push origin master
```

安装包默认允许改安装路径。缓存、配置、临时文件写在**安装目录下的 `data/`**（开发时是项目里的 `.appdata/`），不要装到没有写权限的位置（例如 Windows 的 Program Files）。

## 目录结构

```
electron/          主进程、preload
src/               渲染进程（TypeScript + CodeMirror + markdown-it）
index.html
build/installer.nsh  Windows 安装/卸载时保留 data 目录
```
