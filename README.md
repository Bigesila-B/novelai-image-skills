# novelai-image

供 Codex、ZCode 等 AI Agent 使用的 NovelAI 生图技能。支持按模型撰写提示词、从图片参考人物或画风、直连 API 生成图片和记录参数。

## 功能

- **精准参考**支持角色、画风、角色＋画风和多图混用。可为每张图设置独立强度，并在本地预检图片、估算附加费。
- **登录方式**：Persistent API Token（推荐）/ 浏览器已有会话 / Cookie / 账密代填 / 手动登录
- **首次引导配置**：agent 一次性问清登录方式和代理端口，测试连通后一条命令保存；令牌 + 代理设置持久化在本地 `credentials/`，**新开对话自动生效**
- **模型**：V5 Full/Curated、V4.5 Full/Curated、V4 Full/Curated（Anime V3 走 UI 流程）
- **提示词**：按模型版本匹配专属格式（V5 自然语言+标签自由混合；V4/V4.5 标签为主+数字权重；V3 纯 Danbooru 标签）。**V5 另集成 nai5-prompting 深度方法**：`references/通用构思.md`（构思层）+ `references/通用写法.md`（写法层，词组/句子实测判据、多角色绑定、漫画分格、检查表），来源 [github.com/Miint-Sunny/nai5-prompting](https://github.com/Miint-Sunny/nai5-prompting)（GPL-3.0）；脚本模式的适配规则见 SKILL.md「V5 桥接要点」
- **直连 API 生成**：不依赖页面 UI；自动解包 ZIP、随机/固定 seed、429 并发锁指数退避重试、生成台账 `manifest.jsonl`
- **生成前标签核对**：`scripts/check-tag.mjs` 每次生成前只读查询 danbooru（写法存在性 / post 量 / 类别，具名角色必查），按"名字直触 / 中间档 / 保守"三档落笔，减少角色设定偏差
- **安全内置**：生图仅允许 novelai.net 系主机；标签核对仅只读 `danbooru.donmai.us`（不携带任何凭据）；DNS 解析后拒绝内网/保留地址、不打印令牌

## 安装

克隆或解压本仓库到 agent 的技能目录（例如 ZCode 的 `~/.agents/skills/`），目录名保持 `novelai-image`。

普通文生图需要 Node.js 18+。精准参考还需要 Python 3 与 Pillow 9.1+，无需安装 npm 依赖。

## 精准参考示例

在对话中附上两张图并说明「用第一张的人物，第二张的画风，画她在窗前读书，先告诉我费用」。同一张图同时提供角色和画风时用 `both`。

```sh
node scripts/generate.mjs --dry-run --model v4.5-full --prompt "reading by a window" --ref "人物.png" --ref-mode character --ref-strength 0.9 --ref "画风.jpg" --ref-mode style --ref-strength 0.55
```

此命令只在本机预检。两张参考图生成一张图，预计额外消耗 **10 Anlas**，基础生成费另计。确认后移除 `--dry-run` 并加 `--max-ref-anlas 10` 即可提交。多张角色参考可能融合人物特征。

参数、依赖、V4.5 保真度、V5 同装偏好和多图用法见 [精准参考指南](references/precise-reference.md)。运行 `node --test tests/precise-reference.test.mjs` 可离线自测，无需令牌。

## 首次使用（引导配置）

1. 对 agent 说要跑图，agent 会按 `SKILL.md` 的「阶段零」**一次性**问你两个问题：**登录方式**（推荐 Persistent API Token）和**是否需要代理**（需要的话端口是多少）。
2. agent 先用 `--check` 测试连通（秒回、不耗 Anlas），确认可用后一条命令把令牌和代理一起保存：

```bash
node scripts/generate.mjs --token-file <令牌文件> --proxy http://127.0.0.1:7897 --save-credential
```

3. 配置存在本地 `credentials/`（令牌 + 代理设置），之后**新开对话**直接说"画什么"即可出图，脚本自动读取，不再出现"没登录/连不上"。以后改代理：`--save-proxy http://127.0.0.1:<新端口>`（清除用 `--save-proxy none`）。

## 代理 / 网络受限环境

本机无法直连 novelai.net 时（表现：fetch failed / 连接超时 / Cloudflare 1010），两种方式任选：

1. **脚本走代理（推荐）**：加 `--proxy` 指向代理的 HTTP/混合端口（Clash 默认 7890 或 7897）：

```bash
node scripts/generate.mjs --check --proxy http://127.0.0.1:7897
node scripts/generate.mjs --proxy http://127.0.0.1:7897 --prompt "..." --model v4.5-full --out ./nai-output
```

也可用环境变量 `NAI_PROXY=http://127.0.0.1:7897` 代替 `--proxy`。脚本通过 HTTP CONNECT 隧道转发，零依赖，Windows/macOS/Linux 均可用，已在 Clash Verge 混合端口实测。

2. **TUN / 系统代理模式**：在代理客户端全局接管流量，脚本不加任何参数直接用。

注意：**不要**把 novelai.net 加进代理的 DIRECT（直连）规则——直连会被 Cloudflare 拦截（1010 错误）；也**不要**改用其他语言重写请求——脚本的载荷结构是抓包实测对齐的，改写后会出现 500/参数错误。

## 生成示例

```bash
node scripts/generate.mjs \
  --prompt "1girl, silver hair, long hair, red eyes, white kimono, cherry blossoms, night" \
  --model v4.5-full --out ./nai-output
```

常用参数：`--negative`、`--width/--height`（默认 832×1216）、`--steps`（默认 23）、`--seed`、`--n`、`--prompts-file`、`--concurrency`、`--check`（只验证令牌）、`--save-credential`（只保存凭据）、`--proxy`（走本地代理）、`--block-nsfw`（仅用户明确要全年龄时加）。

## 安全说明

- 本地持久化功能会将令牌和设置明文保存在 `credentials/`。也可以仅通过 `NAI_TOKEN_FILE` 提供技能目录外的令牌文件。不要将令牌放入提示词、源码、聊天或提交记录。
- 发布时只打包已审核的源码、文档和测试。排除 `credentials/`、环境变量文件、用户参考图、生成图片和台账。保留本机现有配置。
- 脚本只向 `image.novelai.net` / `api.novelai.net` 发请求，并校验 DNS 解析结果不是内网地址；`check-tag.mjs` 只读 `danbooru.donmai.us` 的 tags.json（不带凭据，UA 固定 `curl/8.7.1` 通过 Cloudflare 挑战）。
- Opus 普通尺寸单张文生图在不超过 28 步时通常免基础费用。V5 另有使用额度。[精准参考](https://docs.novelai.net/en/image/precisereference/)每张参考图每张成图额外计费 5 Anlas。
- NovelAI 同时只允许一枚 Persistent API Token，重新生成会使旧的失效。
