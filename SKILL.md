---
name: novelai-image
description: 用 NovelAI（NAI）生成图片，管理登录配置，按模型写提示词并核对 Danbooru 标签。支持文生图、V4.5 和 V5 精准参考（角色、画风、角色＋画风、多图混用）、批量生成与参数记录。用户指定 NovelAI、要求在 novelai.net 上跑图，或在已确定的 NAI 工作流中提供参考图、令牌、续画需求时使用。
---

# NovelAI 跑图（浏览器登录 + 直连 API 生成）

先区分离线预检与实际生成。只看参数、核对参考图或估算附加费时，用 `--dry-run` 即可，跳过登录、联网查标签和生图。实际生成时，按需登录、选模型、设置参考、核对标签、生成并交付。

浏览器操作使用本会话的 Browser Use 工具（control-browser），由主 agent 亲自执行，不得委托给子 agent。

## 硬性规则（先读）

- **凭证安全**：优先复用本地配置。首次登录建议让用户用本地令牌文件或环境变量，避免把密钥贴到聊天或命令行。不要回显、记录或提交令牌。经用户同意后可持久化至技能目录的 `credentials/`。仅在本地保存令牌与代理设置。发布时从干净仓库按文件清单打包，排除凭据、用户原图、成图、台账及临时文件，不删除用户现有配置。
- **请求白名单**：生图/登录/浏览器操作只发往 `https://` + `image.novelai.net` / `api.novelai.net` / `novelai.net`；**只读标签核对**额外放行 `https://danbooru.donmai.us`（含 dapi 备份，`scripts/check-tag.mjs`，不携带任何凭据，UA 固定 `curl/8.7.1` 以过 Cloudflare 挑战）。所有请求发前校验 host，拒绝 localhost、环回、私有和保留地址（脚本已内置）。
- **并发限制重试**：HTTP 429 由脚本自动退避处理，默认最多尝试 5 次。不要额外并发提交同一任务。
- **默认允许 NSFW**：不要把 `nsfw` 写进负面提示词（UC），不要主动加 `rating:general` 来压成人向。API 默认 `ucPresetId: "none"`。只有用户明确说「不要 NSFW / 全年龄」时才加限制。服务器 403 内容政策拒绝时如实告知，不改提示词反复撞墙。
- **费用**：未指定尺寸时优先竖版 `832×1216`、横版 `1216×832`、方形 `1024×1024`，步数不超过 28。Opus 在普通单张文生图条件下通常免基础费用，V5 还受使用额度限制。精准参考无论订阅档位均额外计费。
- **预算**：需要消耗 Anlas 时先核对订阅和费用。用户已授权明确预算时直接在范围内执行，无需重复询问。尚未授权费用时先说明预计费用并确认。不得将参考附加费当成全部费用。
- **生成入口**：使用 `scripts/generate.mjs`。排查令牌和网络用 `--check`。精准参考失败时先核查生成结果及费用，不自动切换到网页或去掉参考重发。

## 精准参考（有参考图时先读）

按 [精准参考指南](references/precise-reference.md) 设置。每张原图对应一个 `--ref`，其后的选项只控制该图。按用户的图序区分用途，不把整套附件一并上传。

- 同角色换场景用 `character`，只借画风用 `style`，一张图同时参考外貌与画风用 `both`。A 图人物配 B 图画风用两组参数。多张角色参考会混合特征，不能把每张图绑定到独立人物。
- 例如 `--ref "A.png" --ref-mode character --ref-strength 0.8 --ref "B.jpg" --ref-mode style --ref-strength 0.4`。V4.5 可加 `--ref-fidelity 0.7`，V5 可为角色或组合参考设置 `--ref-same-outfit on|off`。
- 可用模型为 V4.5 / V5 的 Full 和 Curated。未指定时优先 `v4.5-full`。脚本不支持的模型或缺图要说明，不能静默丢掉参考图。
- 实际出图前用相同参数加 `--dry-run`，核对文件顺序、用途、尺寸、出图总数与参考费。附加费为 5 Anlas × 参考图数 × 成图数。`both` 按一张参考图计费。
- 实际提交时带上 `--max-ref-anlas` 限制本次命令的参考附加费，另行核对基础费用。用户给总额上限时，按已用额度逐次扣减。终止条件为达到要求、预算用尽或扣费状态不明。
- 若要求完全免费，不上传图片做精准参考。可先提供离线预检或经用户同意改用纯文字描述。

## 阶段零：首次使用 / 引导配置（问答 → 测试 → 保存）

目标：首次使用时向用户**一次性**问清「登录方式 + 是否需要代理」，测试连通后把令牌和代理写入技能目录（`credentials/`），之后**新开对话也自动生效**，直接生成。

1. **先查已存配置**：已配置时跳过登录，进入阶段二，仍需检查本次参考图和预算。持久令牌或会话令牌失效时再刷新。
2. **没有配置时，向用户一次性提问**（一条消息问完，不要挤牙膏）：
   - 登录方式优先用本地 Persistent API Token 文件，可在 Account Settings → Account 获取。重新生成会使旧令牌失效。也可使用浏览器已有会话或手动登录。
   - 「**这台机器访问 NovelAI 需要代理吗？需要的话端口是多少？**（Clash 常见 7897 或 7890；不确定就说不知道，我帮你测）」
3. **测试连通**（不保存、不耗 Anlas）：
   ```bash
   node <技能目录>/scripts/generate.mjs --check --token-file <令牌文件> --proxy http://127.0.0.1:<端口>
   ```
   - 输出 `ok: true` + 订阅档位 → 通过，进入第 4 步；用户说不用代理就省略 `--proxy`。
   - network error → 换端口再试（7897 / 7890 / 7899…）、确认代理客户端开着，或让代理开 TUN 模式；401 → 令牌复制不完整或已失效，让用户重新提供。
4. **保存配置**（一条命令同时存令牌和代理）：
   ```bash
   node <技能目录>/scripts/generate.mjs --token-file <令牌临时文件> --proxy http://127.0.0.1:<端口> --save-credential
   ```
   不需要代理就省略 `--proxy`；用浏览器会话提取的令牌同理。保存后删除令牌临时文件，不回显令牌内容。以后改代理：`--save-proxy http://127.0.0.1:<新端口>`（清除用 `--save-proxy none`）。
5. **端到端验证**：裸跑 `--check` 检查已保存配置。仅在用户要求实际出图时生成，测试也计入用户预算。
6. **代理说明**：脚本走 HTTP CONNECT 隧道，代理优先级 `--proxy` 参数 > 环境变量 `NAI_PROXY` > `credentials/settings.json`；TUN/系统代理模式下无需任何参数。**不要**自写 Python/其他客户端重写请求，**不要**把 novelai.net 加进代理的 DIRECT 直连规则（直连会被 Cloudflare 1010 拦截）。

## 阶段一：登录

优先级：已存储凭据（阶段零命中即跳过本阶段）> 浏览器已有会话 > Cookie/Token > 账密代填 > 手动登录。

1. 打开 `https://novelai.net/image`，`waitForLoadState("domcontentloaded")` 后做一次 `domSnapshot()`。
2. 判断登录态：快照里找 "Log in" / "Sign up" 入口（= 未登录），或用户头像、订阅标识、可用的 Generate 按钮（= 已登录）。
3. 未登录时，按用户提供的方式处理：
   - **Cookie/Token 方式**：见 `references/webui-and-api.md` 的注入步骤。注入后 reload 页面并重新验证登录态。
   - **账密代填**：进入登录表单，填入 email + password 并提交。一旦出现验证码（reCAPTCHA）或两步验证，立即改让用户手动完成，不要反复尝试。
   - **手动登录**：告诉用户"浏览器窗口已打开 NovelAI，请登录你的账号"，然后每 10 秒重新快照检查一次，最多等 5 分钟。
4. 登录成功标准：快照中不再有 Log in 入口，Generate 按钮可用（会显示 Anlas 费用）。

## 阶段二：选模型 + 写提示词

1. 按 `references/models.md` 选模型。用户指定模型时优先遵循，使用参考图时核对兼容性。已有参考图的任务按上文「精准参考」分配图片后再写提示词。
2. **写提示词按版本分流**：
   - **V5** → 用集成的 nai5-prompting 方法（`references/通用构思.md` 管"想画什么"，`references/通用写法.md` 管"怎么写"）：需求模糊时先构思（需求分档 A–D、编剧→监督→原画→摄影四工序、版权角色先查档案），落笔按写法篇（字段模板、顺序、词组/句子判据、多角色绑定、漫画分格）。与 prompt-formats.md 冲突处以写法篇为准；适配脚本模式的差异见下节「V5 桥接要点」。
   - **V4.5 / V4 / V3** → 仍按 `references/prompt-formats.md` 生成与所选模型版本匹配的提示词。V3 和 V4/V5 语法互不兼容，绝不混用。
3. **标签核对（每次生成前必做；具名角色必查）**：跑 `node <技能目录>/scripts/check-tag.mjs --tag "<danbooru写法>" [--tag "…"]`（代理优先级同生成脚本：`--proxy` > `NAI_PROXY` > `credentials/settings.json`——什么都没配过才需要传 `--proxy`；本机已存代理会自动读取）。核对三点：**写法是否存在、post 量量级、类别**（character/copyright/general/artist…）。据结果定写法（写法篇 §3.7）：
   - 命中且 post ≥ 1000 → 名字直触（版权角色不列外貌）；post < 1000 → 名字照写，输出末尾提醒"该角色激活力可能不足：一致性差、多人同框易被盖过，必要时加权或单独出"；
   - 0 命中或全是 0 post 别名 → 读脚本通配候选改写法；仍无 → 中间档：名字照写（拼法拿不准加半角括号+作品名）+ 2–3 个**结构性**外观词兜底 + 输出末尾一行风险提示（构思篇「知识库时限」）；
   - **核对失败（网络/Cloudflare 挑战重试耗尽）** → 这是"查不了"，不是"查无此名"：回退保守写法（只写名字/作品名、不列外貌、不补不确定职能），下次生成再核。
   拿不准的普通标签在同一调用里一并核对（多个 `--tag`），尤其是写法篇 §3.5 的服装状态词：`loose socks`=堆堆袜、`single thighhigh`=只穿一只，语义≠字面。
4. 标签词汇尽量遵循 Danbooru 规范；V5 下拿不准的 tag 用写法篇 §2–§4 的判据决定词组还是句子。
5. 首次生成或批量任务开始前，向用户展示模型、正负提示词要点。有参考图时还要列明每张图的用途、强度和预计附加费。同一任务的连续迭代可在授权范围内直接跑。

## V5 桥接要点（集成自 nai5-prompting，来源 Miint-Sunny/nai5-prompting，GPL-3.0）

方法文件本身来自 `github.com/Miint-Sunny/nai5-prompting`，原样保留，只在这里声明脚本模式的适配规则。继承它随文件带进来的三条铁律：**① 质量词不手写**（前端预设/脚本自动附加，写了=重复注入）；**② 版权角色只写 `girl/boy, 角色名`**，不再列发色/发型/眼睛（名字自带设定）；**③ 画师串只用用户给的**，没有就留 `<画师串：自己贴>` 或整行省略，绝不自编。

与脚本模式（`scripts/generate.mjs`）的匹配关系——方法文件里没有、用脚本时必须记住的：

- **无角色栏**：API 载荷的 `char_captions`/`characterPrompts` 为空，写法篇的 `Character N` 栏和 Custom position 在脚本模式**不存在**。多角色（含版权角色）改为在主提示词用 `|` 分隔角色段（见 prompt-formats.md V5 多角色写法）：写法篇里该进角色栏的外貌写进对应角色段，动作/归属写进句子并指明是哪一段。真实多角色交互（`source#`/`target#` 框内写法）或需要前后景层次的图，走 UI 流程（webui-and-api.md），脚本模式退而求其次。单人且外貌简单时把外貌直接写进主提示词（写法篇 §0：作者B 90% 的图这么写），这是脚本模式的常态。
- **质量词**：脚本 `--quality` 默认自动追加质量词（等于前端预设），提示词里**不要**写 `very aesthetic`/`masterpiece`/`no text`；用户明确要更高完成度时用 `--no-quality` + 手写（放提示词末尾）。
- **复杂度默认不加**：`high complexity` 等是功能开关不是质量尾（写法篇 §3.10），prompt-formats.md 里 V5「默认推荐 high complexity」的写法在 V5 下不用；按写法篇判据需要时才加。
- **UC 两档**：不传 `--negative` 时脚本注入默认画质 UC（相当于"默认预设"）；有明确排除项时用 `--negative` 只写排除项本身，不抄预设串。
- **标签核对（新增必做步骤）**：阶段二第 3 步 `scripts/check-tag.mjs`。原因：版权角色知识库有边界、凭印象补外观实测错误率高（写法篇 §3.7：一次补 14 个属性错 9 个）。核对完按"直触 / 中间档 / 保守"三档落笔；核对失败≠查无此名，一律回退保守写法。
- **公开版缺口**：构思篇/写法篇引用的「群偏好」池子、群频次表、个人-X 技能不在包内（作者已在文末注明），引用处按常识取材；写法篇 §10 的统计与实测结论、§8 排查表、§9 检查表均可用。
- V5 出图交付前过一遍写法篇 §9 检查表；排查出图问题用写法篇 §8。

## 阶段三：生成（脚本直连 API，优先）

前提：有可用令牌（已存凭据 / 用户提供的令牌 / 浏览器会话提取），生成走 `scripts/generate.mjs`，不依赖页面 UI。

1. **确定令牌**（按优先级，不要每张图都重抽）：
   - 已存凭据 `credentials/api-token.txt` 存在 → 什么都不用做，脚本自动读取；
   - 用户直接提供了令牌/Cookie → 用 `--token-file`（Cookie 方式见 `references/webui-and-api.md`）；
   - 都没有时按阶段零配置，不擅自替换或持久化用户凭据。
2. **跑脚本**（凭据已保存时不带任何令牌参数；未保存时用 `NAI_TOKEN_FILE` 指向临时令牌文件）：
   ```bash
   node <技能目录>/scripts/generate.mjs \
     --prompt "1girl, silver hair, ..." --model v4.5-full --out <工作目录>/nai-output
   ```
   - 模型键：`v5-full` / `v5-curated` / `v4.5-full` / `v4.5-curated` / `v4-full` / `v4-curated`
   - 可选参数：`--negative`、`--width/--height`（默认 832×1216）、`--steps`、`--scale`、`--sampler`、`--seed`、`--n`（同一提示词张数）、`--prompts-file`（每行一条提示词）、`--concurrency`（并行路数，默认 1）、`--timeout-ms`（单次请求超时，默认 120000）、`--attempts`（并发重试上限，默认 5）、`--no-quality`、`--block-nsfw`（仅当用户明确要求全年龄时才加）；工具型参数：`--save-credential`（只保存凭据后退出）、`--check`（只验证令牌后退出）、`--proxy http://127.0.0.1:7897`（走本地代理，或环境变量 `NAI_PROXY`）
   - 精准参考用 `--ref 图片路径 --ref-mode character|style|both`，每张图各写一组，详见 `references/precise-reference.md`。普通文生图不传参考参数。
   - **批量策略**：这个账号实测同时只能跑 1 张（429 `Concurrent generation is locked`）。默认 `--concurrency 1` 串行；不要盲目开 2。等待超过 5 秒会打心跳。429 用指数退避（1s/2s/4s/8s）等上一张完成，而不是每秒狂打。
3. **读结果**：stdout 是 JSON，含 `files`、`manifest`、`records`。参考任务另有 `reference_anlas_total` 估算值。401 检查令牌，402 核对余额，403 如实说明，429 等待并发锁释放。若参考任务超时，先确认服务端是否已生成或扣费。
4. **令牌清理**：回合结束前删除临时令牌文件。

## 阶段四：交付

1. 脚本已把图存到 `--out` 目录（默认 `<当前工作目录>/nai-output/`），命名 `NAI_{模型}_{yyyymmdd_hhmmss}.png`。
2. 用 markdown 文件链接把图发给用户，多张用列表。建议同时展示 seed（复现要用）。
3. 台账 `nai-output/manifest.jsonl` 记录模型、提示词、seed、尺寸与文件路径。参考任务另记参考文件名、模式、参数、处理后尺寸和单张参考附加费。复现时需要原图，按原顺序重新传入。
4. UI 兜底适用于可确认没有重复扣费的情况。参考任务失败先核对本地台账和服务端余额，不能静默改成普通文生图。

## 出错速查

| 现象 | 处理 |
|---|---|
| 429 / "user concurrency limit exceeded" | 脚本默认最多尝试 5 次，指数退避。仍失败时说明情况 |
| 401 令牌失效 | 先跑 `--check` 定位：401 = 令牌无效（复制不完整/被重新生成吊销）→ 回阶段零重新获取并 `--save-credential` 刷新 |
| 500 / 531 / 551 或网络超时 | 用 `--check` 核对连接与余额。精准参考请求结果不明时停止，避免重复计费 |
| 本机无法直连 NovelAI | 加 `--proxy http://127.0.0.1:7897`（Clash/v2Ray 的 HTTP/混合端口，或环境变量 `NAI_PROXY`）走 CONNECT 隧道；或代理开 TUN/系统代理模式。不要给 novelai.net 加 DIRECT 规则（直连被 Cloudflare 1010 拦截），不要自写 Python 客户端 |
| 402 Anlas 不足 | 核对余额和参考张数。改成 V4.5 也不会免除精准参考附加费 |
| 403 内容政策拒绝 | 告知用户，不绕过 |
| 标签核对失败（网络/Cloudflare 403 重试耗尽） | 回退保守写法（只写名字/作品名、不列外貌、不补不确定职能），稍后再核——这是"查不了"，不是"查无此名" |
| "The paint's run dry" 弹窗（UI 流） | Anlas 不足/订阅过期：告知用户，不重复点击 |
| 脚本报"no PNG data"/端点变更 | 读 `references/webui-and-api.md`，必要时回退 UI 流程 |
| 会话过期 / 未登录 | 回阶段零查凭据、阶段一重新登录 |

## 参考资料

- 精准参考与预算 → [references/precise-reference.md](references/precise-reference.md)
- 选模型 → `references/models.md`
- 写提示词（V4.5 / V4 / V3）→ `references/prompt-formats.md`（每个版本都有模板和完整实例）
- 写提示词（V5 构思层 → 想画什么）→ `references/通用构思.md`（需求分档 A–D、编剧→监督→原画→摄影分镜管线、版权角色查档、方案差异化）
- 写提示词（V5 写法层 → 怎么写）→ `references/通用写法.md`（字段模板、内容顺序、词组/句子实测判据、`source#`/`target#`/`mutual#` 多角色绑定、漫画分格、§8 排查表、§9 发布前检查表、§10 实测依据与局限）
- 生成脚本 → `scripts/generate.mjs`（Node 18+，普通文生图无第三方依赖，精准参考另需 Python 3 与 Pillow）。`--help` 查看参数，`--dry-run` 离线预检，`--check` 验证订阅。
- 标签核对 → `scripts/check-tag.mjs`（只读 danbooru tags.json，无凭据；`--tag` 可多个、`--proxy` / `NAI_PROXY` / 已存代理；exact 0 贴或 0 命中时自动列通配候选写法）
- Token 提取 / UI 细节 / Cookie 注入 / API 载荷实测记录 → `references/webui-and-api.md`
- V5 提示词方法原始出处 → `github.com/Miint-Sunny/nai5-prompting`（GPL-3.0；含完整版与分析工具的独立仓库）
