// Local image preparation and NovelAI Precise Reference parameters. No HTTP or credentials.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const PREPARE = fileURLToPath(new URL("./prepare-reference.py", import.meta.url));
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const COST_PER_REF = 5;
const OPTIONS = new Map([
  ["--ref-mode", "mode"], ["--char-ref-mode", "mode"],
  ["--ref-strength", "strength"], ["--char-ref-strength", "strength"],
  ["--ref-fidelity", "fidelity"], ["--char-ref-secondary", "secondary"],
  ["--ref-same-outfit", "sameOutfit"],
]);

// Each option belongs to the most recent image. Older single-image commands
// sometimes put --char-ref-* options before --char-ref.
export function readReferenceOption(refs, flag, next) {
  if (flag === "--ref" || flag === "--char-ref") {
    const file = next();
    if (refs.length === 1 && !Object.hasOwn(refs[0], "file")) refs[0].file = file;
    else refs.push({ file });
    return true;
  }
  const key = OPTIONS.get(flag);
  if (!key) return false;
  if (!refs.length) {
    if (!flag.startsWith("--char-ref-")) throw new Error(`${flag} 必须跟在 --ref 图片路径后`);
    refs.push({});
  }
  const current = refs.at(-1);
  if (Object.hasOwn(current, key)) throw new Error(`第 ${refs.length} 张参考图重复指定 ${flag}`);
  current[key] = next();
  return true;
}

function numberIn(value, upper, option) {
  const v = Number(value);
  if (String(value).trim() === "" || !Number.isFinite(v) || v < 0 || v > upper) {
    throw new Error(`${option} 必须为 0–${upper} 的数值`);
  }
  return v;
}

function settings(ref, v5) {
  if (!ref.file?.trim()) throw new Error("缺少 --ref 或 --char-ref 图片路径");
  let mode = (ref.mode ?? "character").toLowerCase();
  if (["both", "character+style", "character-style", "character-and-style"].includes(mode)) mode = "character&style";
  if (!["character", "style", "character&style"].includes(mode)) {
    throw new Error("--ref-mode 仅支持 character、style、both（角色＋画风）");
  }
  const strength = numberIn(ref.strength ?? 1, v5 ? 5 : 1, "--ref-strength");
  if (ref.fidelity !== undefined && ref.secondary !== undefined) {
    throw new Error("--ref-fidelity 与 --char-ref-secondary 不可同时提供");
  }
  if (!v5) {
    if (ref.sameOutfit !== undefined) throw new Error("--ref-same-outfit 只适用于 V5");
    const secondary = ref.secondary !== undefined
      ? numberIn(ref.secondary, 1, "--char-ref-secondary")
      : 1 - numberIn(ref.fidelity ?? 1, 1, "--ref-fidelity");
    return { mode, strength, fidelity: Number((1 - secondary).toFixed(12)), caption: mode, secondary };
  }
  if (ref.fidelity !== undefined || numberIn(ref.secondary ?? 0, 1, "--char-ref-secondary") !== 0) {
    throw new Error("V5 没有 Fidelity 滑杆，请移除 --ref-fidelity 或非零的 --char-ref-secondary");
  }
  if (ref.sameOutfit !== undefined && (mode === "style" || !["on", "off"].includes(ref.sameOutfit))) {
    throw new Error("--ref-same-outfit on|off 仅适用于 V5 的角色或角色＋画风模式");
  }
  const same = ref.sameOutfit === undefined ? mode === "character&style" : ref.sameOutfit === "on";
  let caption = mode;
  if (mode === "character" && same) caption = "character_mainoutfit";
  if (mode === "character&style" && !same) caption = "character&style_anyoutfit";
  return { mode, strength, ...(mode === "style" ? {} : { same_outfit: same }), caption, secondary: 0 };
}

function normalize(file, family) {
  if (/^(?:[a-z][a-z\d+.-]*:\/\/|data:|[\\/]{2})/i.test(file)) throw new Error("仅接受本地图片路径");
  let input;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error();
    input = fs.readFileSync(file);
  } catch {
    throw new Error("无法读取本地文件，请检查路径和权限");
  }
  if (!(input.subarray(0, 8).equals(PNG) || input[0] === 255 && input[1] === 216 ||
        input.toString("ascii", 0, 4) === "RIFF" && input.toString("ascii", 8, 12) === "WEBP")) {
    throw new Error("仅支持静态 PNG、JPEG 或 WebP 图片");
  }
  const candidates = process.env.NAI_PYTHON ? [[process.env.NAI_PYTHON]]
    : process.platform === "win32" ? [["python"], ["py", "-3"], ["python3"]] : [["python3"], ["python"]];
  // Pass pixels through pipes. No shell, filenames, auth variables or temporary uploads.
  const env = {};
  for (const key of ["PATH", "SystemRoot", "WINDIR", "LOCALAPPDATA", "USERPROFILE", "HOME", "TEMP", "TMP", "TMPDIR", "LANG", "VIRTUAL_ENV"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const [exe, ...args] of candidates) {
    const result = spawnSync(exe, [...args, "-I", PREPARE, family], {
      input, env, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 60000,
    });
    if (result.error?.code === "ENOENT" || result.status === 3 || result.status === 9009) continue;
    if (result.error) throw new Error("参考图预处理失败，请检查 Python 环境或图片大小");
    if (result.status !== 0 || !result.stdout.subarray(0, 8).equals(PNG)) {
      throw new Error("参考图解码失败，请使用完整的静态 PNG、JPEG 或 WebP 图片");
    }
    return result.stdout;
  }
  throw new Error("参考图预处理需要 Python 3 和 Pillow ≥ 9.1。可用 NAI_PYTHON 指定已安装 Pillow 的解释器");
}

export function planReferences(refs, model, outputs, maxCost) {
  const extra = refs.length * COST_PER_REF * outputs;
  if (maxCost !== undefined) {
    if (!String(maxCost).trim() || !Number.isSafeInteger(Number(maxCost)) || Number(maxCost) < 0) {
      throw new Error("--max-ref-anlas 必须为非负整数");
    }
    if (extra > Number(maxCost)) throw new Error(`参考附加费 ${extra} Anlas 超出 --max-ref-anlas ${maxCost}，未提交`);
  }
  if (refs.length && !/^v(4\.5|5)-(full|curated)$/.test(model)) {
    throw new Error("精准参考仅支持 V4.5 和 V5 的 Full / Curated");
  }
  const family = model.startsWith("v5-") ? "v5" : "v4.5";
  const checked = refs.map((ref, i) => {
    try { return settings(ref, family === "v5"); }
    catch (e) { throw new Error(`参考图 ${i + 1}：${e.message}`); }
  });
  const images = [];
  const references = checked.map(({ caption, secondary, ...summary }, i) => {
    const file = refs[i].file;
    let png;
    try { png = normalize(file, family); }
    catch (e) { throw new Error(`参考图 ${i + 1}：${e.message}`); }
    images.push(png.toString("base64"));
    return {
      file: path.basename(file), ...summary,
      width: png.readUInt32BE(16), height: png.readUInt32BE(20),
    };
  });
  const parameters = refs.length ? {
    director_reference_images: images,
    director_reference_descriptions: checked.map(({ caption }) => ({
      caption: { base_caption: caption, char_captions: [] }, legacy_uc: false,
    })),
    director_reference_information_extracted: checked.map(() => 1),
    director_reference_strength_values: checked.map(r => r.strength),
    director_reference_secondary_strength_values: checked.map(r => r.secondary),
  } : {};
  return {
    parameters,
    summary: {
      references, outputs, reference_anlas_per_image: refs.length * COST_PER_REF,
      reference_anlas_total: extra,
      warnings: [
        ...(refs.length ? ["仅估算精准参考附加费，基础生成费另计。"] : []),
        ...(checked.filter(r => r.mode !== "style").length > 1
          ? ["多张角色参考会融合，无法逐张绑定独立角色。"] : []),
      ],
    },
  };
}
