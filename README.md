# 🎰 标定你的幸运 — 年会抽奖系统 v2.0

一个开箱即用的网页端老虎机抽奖系统，支持单/多列 Excel 导入名单、3D 滚筒动画、3 套年会主题、多轨音效与试听、跨平台本地服务端自动持久化与快照备份，适合年会、团建、发布会等线下大屏场景。

## 截图预览

| 抽奖主界面 | 导入名单后 | 抽奖进行中 | 中奖名单 |
|---|---|---|---|
| ![抽奖主界面](screenshot.png) | ![导入名单后](screenshot-with-list.png) | ![抽奖中](screenshot-draw.png) | ![中奖名单](screenshot-winners-list.png) |

---

## 核心特性（v2.0 升级）

### 抽奖核心与数据安全
- **单/多列 Excel 兼容导入** — 支持标准列（`工号 / 姓名 / 人员分组`），也兼容仅一列「姓名」的极简表格（自动分配 8 位工号）；内置「一键加载演示名单」与 CSV 模板下载
- **密码学安全随机** — 使用 `crypto.getRandomValues` 拒绝采样 Fisher-Yates 洗牌，杜绝取模偏差
- **跨平台自动持久化** — 提供零依赖 Python 3 本地服务端（`server.py`）与 Windows PowerShell 服务端（`start_server.ps1`），参与名单、中奖记录、历史操作与全部设置自动落盘至 `data/state.json`，刷新页面零丢失
- **服务端快照备份** — 支持一键创建、列表查看与恢复历史快照（自动保留最近 30 份），防年会现场误操作
- **奖项就地编辑与分组排除** — 支持在控制台直接新增、编辑、切换、删除奖项并写回 `prizes.json`（完整保留 `blacklist` 分组排除规则）
- **移除与撤销自动回补** — 中奖名单单个移除或历史记录整轮撤销，均自动回补奖项剩余名额与奖池人员

### 界面美学与大屏体验
- **三套年会视觉主题** — 一键切换「经典红金 / 曜黑鎏金 / 赛博紫金」，并支持现场自定义活动主标题
- **3D 老虎机质感升级** — 鎏金双边框、呼吸跑马灯珠、3D 物理滚筒弧面阴影与激光中奖线，支持 1~5 台并行抽取与三种抽取节奏
- **4-Tab 现代控制台** — 将设置面板清晰划分为「数据奖项 / 抽奖控制 / 音效氛围 / 主题备份」，左上角常驻轻量控制栏（含全屏切换与服务端同步状态指示）
- **中奖名单搜索筛选与打印** — 支持按姓名/工号实时搜索、按奖项筛选、一键导出带时间戳的 CSV 与打印友好排版
- **非阻塞交互** — 全面采用顶部 Toast 通知与主题化确认弹窗，彻底消除浏览器原生 `alert/confirm` 对大屏的打断

### 音效与快捷键
- **总开关 + 4 轨独立调节** — 拉杆 / 转盘 / 回弹 / 中奖音效各自独立开关、音量百分比显示与一键试听
- **全键盘大屏操控** — `Space`（可自定义）抽取/叫停 · `↑↓` 翻页 · `F` 全屏切换 · `Esc` 统一关闭弹窗与面板

---

## 快速上手

### 1. 启动本地服务（推荐，支持自动持久化与照片墙）

```bash
# macOS / Linux（零依赖，仅需 Python 3.9+）
cd 老虎机抽奖
./start_server.sh
# 或指定端口：./start_server.sh 8080
# 或直接运行：python3 server.py --port 8099

# Windows PowerShell
cd 老虎机抽奖
.\start_server.ps1

# Windows CMD
start_server.bat
```

启动后浏览器会自动打开 `http://127.0.0.1:8099/`（若端口被占用将自动顺延），左上角显示绿色 **「本地服务已同步」** 即表示已启用服务端自动持久化。

### 2. 准备名单或直接体验

- **快速体验**：点击首启引导中的 **「✨ 加载演示名单体验」**，或在「控制台 → 数据奖项」中点击加载演示名单。
- **导入真实名单**：支持 `.xlsx` / `.xls` 文件，可包含 `工号`、`姓名`、`人员分组`（选填，用于黑名单排除），也可只提供一列 `姓名`。

### 3. 本地服务端 REST API

| 接口 | 方法 | 说明 |
| :--- | :--- | :--- |
| `/api/health` | `GET` | 服务健康检查与版本信息 |
| `/api/prizes` | `GET` / `POST` | 读取或原子写入 `prizes.json`（完整保留 `blacklist`） |
| `/api/state` | `GET` / `POST` | 读取或原子持久化完整会话快照 `data/state.json` |
| `/api/backups` | `GET` / `POST` | 列出或创建 `data/backups/` 历史快照 |
| `/api/backups/<name>` | `GET` | 读取指定快照详情 |
| `/api/photowall` | `GET` | 扫描 `photowall/` 图片目录并返回 URL 列表 |

---

## 文件结构

```text
老虎机抽奖/
├── index.html                  # 主页面（4-Tab 控制台 + 三屏舞台）
├── style.css                   # 三主题设计系统 + 3D 滚筒样式
├── script.js                   # 前端核心逻辑与交互控制
├── api_client.js               # 后端同步、CSPRNG 洗牌、Excel 解析工具模块
├── server.py                   # 跨平台 Python 3 零依赖本地服务端
├── start_server.sh             # macOS / Linux 一键启动脚本
├── start_server.ps1            # Windows PowerShell 服务端脚本
├── start_server.bat            # Windows CMD 启动入口
├── prizes.json                 # 默认奖项配置
├── sw.js                       # PWA 离线缓存（跳过 /api/*，配置网络优先）
├── manifest.webmanifest        # PWA 应用清单
├── confetti.browser.min.js     # 彩纸特效库
├── wav/                        # 音效资源（拉杆 / 转盘 / 回弹 / 中奖）
└── tests/
    └── test_server.py          # 后端 REST API 自动化单元测试
```

---

## 自动化测试

```bash
python3 老虎机抽奖/tests/test_server.py
```
