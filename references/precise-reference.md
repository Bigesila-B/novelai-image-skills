# NovelAI 精准参考

用用户指定的本地图片引导人物外貌或画风。支持 V4.5 和 V5 的 Full / Curated。原图只在正式生图时随请求发给 NovelAI。选择图片前先分清用户希望保持的部分和准备改变的部分。

| 用户需求 | 参数 | 提示词重点 |
|---|---|---|
| 同一个人物，改场景或动作 | `--ref "人物.png" --ref-mode character` | 写清新动作、视角、场景和必须保留的特征 |
| 只借配色、笔触或上色方式 | `--ref "画风.jpg" --ref-mode style` | 独立描述新主体，避免把参考人物也写进提示词 |
| 同时保留人物和画风 | `--ref "设定.png" --ref-mode both` | 同一张图只计一份参考费 |
| 图一人物，图二画风 | `--ref "A.png" --ref-mode character --ref "B.webp" --ref-mode style` | 按图片顺序设置，两个强度分别调整 |

多张角色参考会混合特征，无法把图片逐一绑定到不同角色。精准参考不能与 Vibe Transfer 一起使用，也不能保证沿用原图构图。用户只要求分析图片或写提示词时，不上传图片。

## 预检和生成

普通文生图只需 Node.js 18+。精准参考另需 **Python 3 与 Pillow 9.1+**，支持静态 PNG、JPEG、WebP。缺少 Pillow 时，在选定的 Python 环境运行 `python -m pip install "Pillow>=9.1"`。脚本按系统查找 Python，可用 `NAI_PYTHON` 指向虚拟环境中的解释器。用 `python -I -c "from PIL import Image; print(Image.Resampling.LANCZOS)"` 检查环境。

以下命令在技能根目录执行。相对图片路径以命令当前目录为准，有空格的路径用引号。每个 `--ref` 开始新的一组参数，未设置的值恢复默认。

```sh
node scripts/generate.mjs --dry-run --model v4.5-full --prompt "solo, reading by a window, afternoon sunlight" --ref "人物.png" --ref-mode character --ref-strength 0.9 --ref-fidelity 0.7 --ref "画风.jpg" --ref-mode style --ref-strength 0.55
```

预检会解码并处理每张图片，输出文件名、顺序、模式、强度、处理后的尺寸、计划成图数和附加费。此时不需要令牌，不查标签，不联网，不写图片或台账。它无法验证订阅、接口可用性或实际效果。

**参考附加费 = 5 Anlas × 参考图数 × 所有输出图片数**。成图数为有效提示词数乘以 `--n`。上例的附加费为 10 Anlas，即使是 Opus 也需要支付。基础生成费另计，V5 还受 Opus 使用额度影响。

正式生成前，单独运行 `node scripts/generate.mjs --check`，核对订阅及可获取的余额。确认用户预算覆盖费用后，在预检命令中移除 `--dry-run`，加上 `--max-ref-anlas 10` 和 `--out "输出目录"`。`--max-ref-anlas` 只限制本次命令的参考附加费，不会统计之前的调用，也不涵盖基础生成费。服务端价格以 [NovelAI 官方说明](https://docs.novelai.net/en/image/precisereference/) 为准。

## 每张图的参数

| 参数 | V4.5 | V5 |
|---|---|---|
| `--ref-mode` | `character`（默认）、`style`、`both` | 同左 |
| `--ref-strength` | 0–1，默认 1 | 0–5，默认 1 |
| `--ref-fidelity` | 0–1，默认 1，值越大越贴近原图 | 不传 |
| `--ref-same-outfit` | 不传 | 角色默认 `off`，组合默认 `on`，纯画风不适用 |

人物动作或镜头变化太小时，先降低强度，V4.5 还可以降低保真度。若人物走样，适当提高角色参考强度并补充少量关键特征。V5 更换服装可显式指定 `--ref-same-outfit off`。

```sh
node scripts/generate.mjs --dry-run --model v5-full --prompt "A violinist plays on a moonlit stage." --ref "设定图.png" --ref-mode both --ref-strength 1.2 --ref-same-outfit off
```

旧命令仍可使用 `--char-ref`、`--char-ref-mode`、`--char-ref-strength`。`both` 等价于 `"character&style"`。V4.5 的旧参数 `--char-ref-secondary` 是接口原值，等于 1 减去保真度，与 `--ref-fidelity` 二选一。V5 的此值固定为 0。

## 处理和排查

- 在本机纠正 EXIF 方向并重新编码为 PNG，清除文件元数据。V4.5 等比缩放并用黑色补边到 1024×1536、1472×1472 或 1536×1024。V5 使用接近原始比例的约 100 万像素画布，居中裁切，保留透明通道。构图靠近边缘时留意裁切。原文件不会改写。
- `manifest.jsonl` 记录每张图的文件名、模式、强度等复现信息。图片内容和登录凭据不会写入台账。请在本地保留原始素材。
- 本地验证参数和生成流程用 `node --test tests/precise-reference.test.mjs`，验证图片解码、方向和尺寸用 `python -I tests/test_prepare_reference.py`。测试使用合成素材和模拟接口，无需账号。
- 参考请求仅对明确的 HTTP 429 并发限制自动退避。超时、网络断开或返回异常时先核对生成记录和余额，不直接重发、切换备用端点或丢弃参考。
- 模型能力和费用见 [官方精准参考文档](https://docs.novelai.net/en/image/precisereference/)、[V5 发布说明](https://journal.novelai.net/precise-reference-v5/) 和 [订阅说明](https://docs.novelai.net/en/subscription/)。
