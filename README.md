# 金砖卡手 / Greed Deck（工作名）

翻牌搏命的摸金卡牌。没有手牌、没有能量、没有血量：每回合从牌库顶一张一张翻，每张牌出声、也干活；随时可以收手，翻过头就爆牌、这一回合白干。
偷到手的赃物洗进你的牌库——翻到它只出声、不干活。**越贪，牌越吵。**

- 每间房有巡逻钟：钟走完还没做完，每回合警戒 +1；警戒到顶就被抓，没上保险的赃物、新牌、带进去的装备牌全部没收。
- 拿每一件赃物之前，界面告诉你爆牌率会从多少涨到多少；回合里一直显示下一张的爆牌率和牌库里还剩什么。
- 撤离要奔逃：赃物越多越难跑，可以当场割肉。
- 局外有永久仓库、黑市和保险箱。

A push-your-luck heist deckbuilder: flip cards off your deck one at a time, bank before the noise busts you, and decide how much loot — which goes into your deck as pure noise — you dare to carry out.

TypeScript，自研 WebGPU 引擎（`engine/` 子模块）。界面全部由显卡画，3D 台面、牌面贴图、声音都是程序生成的，仓库里没有美术和音频资源。
规则、调出来的数和模拟的验收表见 [docs/设计.md](docs/设计.md)。现在是第一个能玩的竖切片（M1）。

## 运行

需要 Node 22+、pnpm 10+，以及支持 WebGPU 的 Chrome 或 Edge（桌面版 113 以上）。

```powershell
git clone --recurse-submodules <本仓库>     # 已经克隆过的：git submodule update --init
pnpm install
pnpm dev        # 打开终端里显示的地址（缺省 http://localhost:5182）
pnpm build      # 生产构建，输出 apps/web/dist/
```

**引擎子模块（`engine/`，dreamengine）是私有仓库**：没有它的访问权限就拉不下子模块、也构建不了。这个仓库里只有游戏自己的代码。

操作：鼠标点界面；`空格` 翻牌，`回车` 收手（在据点是出发），`1` `2` `3` 三种手法，`D` 奔逃时丢掉刚翻出的赃物，`M` 静音。

地址参数：`?seed=数字` 固定随机，`?fresh=1` 不读存档，`?mute=1` 静音，`?fast=1` 动画一步到位。存档在浏览器的 localStorage，只存局外。

画面右下角的小字是版本号（`轮次 · 提交`），点一下复制；反馈问题时带上它。线上的 `/build.json` 是同一个版本号。开新一轮只改仓库根 `package.json` 的 `"round"`。

线上试玩：<https://greed.lspstudio.app>（手动发布：`pnpm deploy:web`，发布地址和密钥放在本机的 `~/.lsp-games.env`，见 `scripts/deploy-site.mjs` 的文件头）。

## 检查

```powershell
pnpm check      # 类型检查 + 单元测试（规则内核、模拟的验收冒烟、界面树）
pnpm sim 3000   # 机器人打 3000 趟一行，出验收表（docs/设计.md 第 4 节）
pnpm qa         # 无头 Chrome 照真人的操作走一整趟（鼠标点按钮、键盘翻牌），关键画面截图到 apps/web/qa/out/
```

## 目录

```
packages/kernel   规则内核：纯 TypeScript，不碰 DOM / GPU
tools/sim         机器人和批量模拟
packages/game     3D 台面、界面、输入、声音
apps/web          入口和端到端自检
engine/           dreamengine 子模块（私有）
docs/设计.md      规则、数值、验收表、未决问题
```
