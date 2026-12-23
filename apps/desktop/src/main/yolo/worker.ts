/**
 * YOLO 推理 worker（票 04/03：main 内 worker_thread，onnxruntime-node CPU EP；不是工具，票 03 §4）。
 * 滑窗规格照票 36：D=1600 画布 → T 阶梯 640→320→160（ov=0.25，conf≥0.3）→
 * 坐标映射回原图 + 跨块 NMS（同病斑跨块置信度取最大）。
 * 模型用 Buffer 加载（中文路径处置，票 02 Q9）；静态形状 ⇒ 顺序循环（batch 不可用）。
 */
import { parentPort, workerData } from "node:worker_threads";
import { InferenceSession, Tensor } from "onnxruntime-node";

const OV = 0.25;
const CONF = 0.3;
const LADDER = [640, 320, 160]; // T 阶梯
const D = 1600; // 画布长边（成本上界，与相机分辨率无关）

interface InitMessage {
  type: "init";
  modelBuffer: ArrayBuffer;
  inputSize: number;
}

interface DetectJob {
  type: "detect";
  jobId: number;
  width: number;
  height: number;
  bitmap: ArrayBuffer; // BGRA（nativeImage toBitmap）
  inputSize: number;
}

export interface DetectionBox {
  classId: number;
  className: string;
  conf: number;
  box: [number, number, number, number]; // 原图坐标 [x, y, w, h]
}

let session: InferenceSession | null = null;
let classNames: string[] = [];

function post(msg: unknown, transfer?: unknown[]): void {
  if (transfer && transfer.length > 0) parentPort?.postMessage(msg, transfer as never);
  else parentPort?.postMessage(msg);
}

function readClassNames(sess: InferenceSession): string[] {
  try {
    const meta = (sess as unknown as { metadataProps?: Array<{ name: string; value: string }>; metadata?: Array<{ name: string; value: string }> }).metadataProps;
    const props = (sess as unknown as { _metadata?: Array<{ name: string; value: string }> })._metadata;
    const all = [...(meta ?? []), ...(props ?? [])] as Array<{ name?: string; value?: string }>;
    const namesEntry = all.find((p) => p?.name === "names");
    if (namesEntry?.value) {
      // ultralytics 导出的 names 形如 {0: 'Bhopper', 1: 'Ghopper', ...}
      const matches = [...namesEntry.value.matchAll(/(\d+)\s*:\s*'([^']+)'/g)];
      if (matches.length > 0) {
        const byId = new Map<number, string>();
        for (const m of matches) byId.set(Number(m[1]), m[2] ?? "");
        return [...byId.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
      }
      try {
        const parsed = JSON.parse(namesEntry.value) as Record<string, string> | string[];
        if (Array.isArray(parsed)) return parsed;
        return Object.entries(parsed)
          .sort((a, b) => Number(a[0]) - Number(b[0]))
          .map(([, v]) => v);
      } catch {
        /* 落空 */
      }
    }
  } catch {
    /* 落空 */
  }
  return [];
}

async function init(msg: InitMessage): Promise<void> {
  const opts = {
    executionProviders: ["cpu"] as const,
    graphOptimizationLevel: "all" as const,
    // 默认会抢满整机；worker 场景给 2-4（票 03 §4）
    intraOpNumThreads: 3,
    executionMode: "sequential" as const,
  };
  session = await InferenceSession.create(new Uint8Array(msg.modelBuffer), opts);
  classNames = readClassNames(session);
  post({ type: "ready", classes: classNames, inputSize: msg.inputSize });
}

// ---------------------------------------------------------------------------
// 预处理：BGRA → 画布（长边 D）→ 切块 → letterbox 640 → CHW float32 RGB
// ---------------------------------------------------------------------------

function bgraToRgbCanvas(bitmap: Buffer, width: number, height: number): { data: Uint8ClampedArray; w: number; h: number } {
  // 先缩到画布（长边 D）
  const scale = Math.min(1, D / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  // 最近的整数比例双线性：直接逐像素最近邻（CPU 上够用，质量由滑窗补偿）
  const canvas = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const si = (sy * width + sx) * 4;
      const di = (y * w + x) * 3;
      // BGRA → RGB
      canvas[di] = bitmap[si + 2] ?? 0;
      canvas[di + 1] = bitmap[si + 1] ?? 0;
      canvas[di + 2] = bitmap[si] ?? 0;
    }
  }
  return { data: canvas, w, h };
}

function cropTile(canvas: { data: Uint8ClampedArray; w: number; h: number }, tx: number, ty: number, t: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(t * t * 3);
  const pad = 114;
  for (let y = 0; y < t; y++) {
    const cy = ty + y;
    for (let x = 0; x < t; x++) {
      const cx = tx + x;
      const di = (y * t + x) * 3;
      if (cy >= canvas.h || cx >= canvas.w) {
        out[di] = pad;
        out[di + 1] = pad;
        out[di + 2] = pad;
        continue;
      }
      const si = (cy * canvas.w + cx) * 3;
      out[di] = canvas.data[si] ?? pad;
      out[di + 1] = canvas.data[si + 1] ?? pad;
      out[di + 2] = canvas.data[si + 2] ?? pad;
    }
  }
  return out;
}

function tileToTensor(tile: Uint8ClampedArray, inputSize: number): Tensor {
  // T×T → inputSize×inputSize（正方形无 letterbox 变形；边界块已 pad 到 T×T），最近邻缩放
  const chw = new Float32Array(3 * inputSize * inputSize);
  const rowPx = Math.round(Math.sqrt(tile.length / 3));
  for (let y = 0; y < inputSize; y++) {
    const sy = Math.min(rowPx - 1, Math.floor((y * rowPx) / inputSize));
    for (let x = 0; x < inputSize; x++) {
      const sx = Math.min(rowPx - 1, Math.floor((x * rowPx) / inputSize));
      const si = (sy * rowPx + sx) * 3;
      const r = tile[si] ?? 0;
      const g = tile[si + 1] ?? 0;
      const b = tile[si + 2] ?? 0;
      chw[y * inputSize + x] = r / 255;
      chw[inputSize * inputSize + y * inputSize + x] = g / 255;
      chw[2 * inputSize * inputSize + y * inputSize + x] = b / 255;
    }
  }
  return new Tensor("float32", chw as unknown as Float32Array<ArrayBuffer>, [1, 3, inputSize, inputSize]);
}

// ---------------------------------------------------------------------------
// 解析：[1, 4+nc, 8400] → 框（640 坐标）
// ---------------------------------------------------------------------------

interface RawBox {
  classId: number;
  conf: number;
  // 640 输入坐标
  cx: number;
  cy: number;
  w: number;
  h: number;
}

function parseOutput(output: Tensor, nc: number, inputSize: number, confThreshold: number): RawBox[] {
  const data = output.data as unknown as Float32Array<ArrayBuffer>;
  const dimsArr = output.dims as number[];
  const anchors = dimsArr[2] ?? 8400;
  const boxes: RawBox[] = [];
  for (let i = 0; i < anchors; i++) {
    let bestClass = -1;
    let bestScore = 0;
    for (let c = 0; c < nc; c++) {
      const v = data[(4 + c) * anchors + i] ?? 0;
      if (v > bestScore) {
        bestScore = v;
        bestClass = c;
      }
    }
    if (bestScore < confThreshold || bestClass < 0) continue;
    boxes.push({
      classId: bestClass,
      conf: bestScore,
      cx: (data[i] ?? 0) * (inputSize / 640),
      cy: (data[anchors + i] ?? 0) * (inputSize / 640),
      w: (data[2 * anchors + i] ?? 0) * (inputSize / 640),
      h: (data[3 * anchors + i] ?? 0) * (inputSize / 640),
    });
  }
  return boxes;
}

function iou(a: { cx: number; cy: number; w: number; h: number }, b: { cx: number; cy: number; w: number; h: number }): number {
  const ax1 = a.cx - a.w / 2;
  const ay1 = a.cy - a.h / 2;
  const ax2 = a.cx + a.w / 2;
  const ay2 = a.cy + a.h / 2;
  const bx1 = b.cx - b.w / 2;
  const by1 = b.cy - b.h / 2;
  const bx2 = b.cx + b.w / 2;
  const by2 = b.cy + b.h / 2;
  const ix = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const iy = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** 跨块 NMS：同类去重，同一病斑跨块命中置信度取最大（票 36 §5）。 */
function nms(boxes: RawBox[], iouThreshold = 0.45): RawBox[] {
  const sorted = [...boxes].sort((a, b) => b.conf - a.conf);
  const kept: RawBox[] = [];
  for (const box of sorted) {
    let duplicate = false;
    for (const k of kept) {
      if (k.classId === box.classId && iou(box, k) > iouThreshold) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) kept.push(box);
  }
  return kept;
}

async function detect(job: DetectJob): Promise<DetectionBox[]> {
  if (!session) throw new Error("模型未初始化");
  const inputSize = job.inputSize;
  const nc = classNames.length > 0 ? classNames.length : 15;
  const bitmap = Buffer.from(job.bitmap);
  const canvas = bgraToRgbCanvas(bitmap, job.width, job.height);
  const scaleBack = Math.max(job.width, job.height) / Math.max(canvas.w, canvas.h);

  let best: RawBox[] = [];
  for (const t of LADDER) {
    const tilesX = Math.max(1, Math.ceil((canvas.w - t * (1 - OV)) / (t * (1 - OV))));
    const tilesY = Math.max(1, Math.ceil((canvas.h - t * (1 - OV)) / (t * (1 - OV))));
    const levelBoxes: RawBox[] = [];
    const step = Math.round(t * (1 - OV));
    const xs = tilesX === 1 ? [0] : [...new Set(Array.from({ length: tilesX + 1 }, (_, i) => Math.min(canvas.w - t, i * step)).map((v) => Math.max(0, v)))];
    const ys = tilesY === 1 ? [0] : [...new Set(Array.from({ length: tilesY + 1 }, (_, i) => Math.min(canvas.h - t, i * step)).map((v) => Math.max(0, v)))];
    for (const ty of ys) {
      for (const tx of xs) {
        const tile = cropTile(canvas, tx, ty, t);
        const tensor = tileToTensor(tile, inputSize);
        const feeds: Record<string, Tensor> = { [session.inputNames[0] as string]: tensor };
        const results = await session.run(feeds);
        const out = results[session.outputNames[0] as string] as Tensor;
        const raw = parseOutput(out, nc, inputSize, CONF);
        for (const b of raw) {
          // 640 坐标 → 块坐标（块为 t×t letterbox 到 640）→ 画布坐标 → 原图坐标
          const k = t / 640;
          const cx = (tx + b.cx * k) * scaleBack;
          const cy = (ty + b.cy * k) * scaleBack;
          const w = b.w * k * scaleBack;
          const h = b.h * k * scaleBack;
          levelBoxes.push({ classId: b.classId, conf: b.conf, cx, cy, w, h });
        }
      }
    }
    const levelBest = levelBoxes.reduce<RawBox | null>((acc, b) => (!acc || b.conf > acc.conf ? b : acc), null);
    if (levelBest && levelBest.conf >= CONF) {
      // 本级已达标：作为该级候选，与更早级合并（阶梯任一级的高置信结果即结论）
      best = best.concat(levelBoxes);
      break;
    }
    if (levelBest) best = best.concat(levelBoxes);
  }
  const kept = nms(best);
  return kept.map((b) => ({
    classId: b.classId,
    className: classNames[b.classId] ?? `class_${b.classId}`,
    conf: Math.round(b.conf * 1000) / 1000,
    box: [
      Math.round(b.cx - b.w / 2),
      Math.round(b.cy - b.h / 2),
      Math.round(b.w),
      Math.round(b.h),
    ],
  }));
}

// ---------------------------------------------------------------------------
// worker 入口
// ---------------------------------------------------------------------------

const initMsg = workerData as InitMessage;
init(initMsg).catch((err) => {
  post({ type: "error", message: err instanceof Error ? err.message : String(err) });
});

parentPort?.on("message", (msg: DetectJob) => {
  if (msg?.type !== "detect") return;
  detect(msg)
    .then((boxes) => {
      post({ type: "done", jobId: msg.jobId, boxes, classes: classNames });
    })
    .catch((err) => {
      post({ type: "done", jobId: msg.jobId, boxes: [], classes: classNames, error: err instanceof Error ? err.message : String(err) });
    });
});
