/**
 * YOLO worker 宿主（main 侧）：懒启动（首次检测才加载模型）、单 worker 串行、
 * 检测结果写入资产表的 detector_payload（票 03 §4：每图必带检测结果）。
 */
import { Worker } from "node:worker_threads";
import { readFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import * as assets from "../assets.js";
import type { AppDirs } from "../paths.js";
import type { PackDetectorMeta } from "@agri/domain";

export interface DetectionResult {
  boxes: Array<{ classId: number; className: string; conf: number; box: [number, number, number, number] }>;
  classes: string[];
  error?: string;
}

interface WorkerLike {
  worker: Worker;
  ready: boolean;
  classes: string[];
  inputSize: number;
  pending: Map<number, (r: DetectionResult) => void>;
  jobId: number;
}

let dirs: AppDirs;
let w: WorkerLike | null = null;
let currentModelId: string | null = null;
let loadError: string | null = null;

export function initYolo(d: AppDirs): void {
  dirs = d;
}

/** 当前已安装检测器状态（设置页 / 会话初始化用）。 */
export function detectorStatus(recommended?: PackDetectorMeta | null): {
  available: boolean;
  activeId?: string;
  sha256?: string;
  matchesRecommended: boolean;
  classes: string[];
  inputSize?: number;
  opset?: number;
  recommended?: { id: string; sha256: string; downloadUrl: string; license: string };
  loadError?: string;
} {
  const files = existsSync(dirs.detectors) ? listOnnx() : [];
  if (files.length === 0) {
    return {
      available: false,
      matchesRecommended: false,
      classes: [],
      recommended: recommended
        ? { id: recommended.id, sha256: recommended.sha256, downloadUrl: recommended.downloadUrl, license: recommended.license }
        : undefined,
      loadError: loadError ?? undefined,
    };
  }
  // 选择：与推荐 sha256 一致的优先，否则取最新的一个
  const matched = recommended ? files.find((f) => f.sha256 === recommended.sha256) : undefined;
  const active = matched ?? files[0];
  if (!active) {
    return { available: false, matchesRecommended: false, classes: [] };
  }
  return {
    available: true,
    activeId: active.meta?.id ?? active.name,
    sha256: active.sha256,
    matchesRecommended: recommended ? active.sha256 === recommended.sha256 : false,
    classes: w?.classes ?? [],
    inputSize: recommended?.inputSize ?? 640,
    opset: recommended?.opset,
    recommended: recommended
      ? { id: recommended.id, sha256: recommended.sha256, downloadUrl: recommended.downloadUrl, license: recommended.license }
      : undefined,
    loadError: loadError ?? undefined,
  };
}

function listOnnx(): Array<{ name: string; path: string; sha256: string; mtime: number; meta?: { id: string } }> {
  const out: Array<{ name: string; path: string; sha256: string; mtime: number; meta?: { id: string } }> = [];
  for (const name of readdirSync(dirs.detectors)) {
    if (!name.endsWith(".onnx")) continue;
    const p = path.join(dirs.detectors, name);
    const sha256 = createHash("sha256").update(readFileSync(p)).digest("hex");
    const metaPath = p.replace(/\.onnx$/, ".json");
    let meta: { id?: string } | undefined;
    if (existsSync(metaPath)) {
      try {
        meta = JSON.parse(readFileSync(metaPath, "utf8")) as { id?: string };
      } catch {
        meta = undefined;
      }
    }
    out.push({ name, path: p, sha256, mtime: statSync(p).mtimeMs, meta: meta as { id: string } | undefined });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function ensureWorker(modelPath: string, inputSize: number): Promise<WorkerLike> {
  if (w && currentModelId === modelPath) return Promise.resolve(w);
  if (w) {
    void w.worker.terminate();
    w = null;
    currentModelId = null;
  }
  loadError = null;
  return new Promise<WorkerLike>((resolve, reject) => {
    const workerPath = path.resolve(import.meta.dirname, "../yolo/worker.js");
    const worker = new Worker(workerPath, {
      workerData: { type: "init", modelBuffer: readFileSync(modelPath).buffer, inputSize },
    });
    const pending = new Map<number, (r: DetectionResult) => void>();
    const wl: WorkerLike = { worker, ready: false, classes: [], inputSize, pending, jobId: 1 };
    worker.on("message", (msg: { type: string; classes?: string[]; jobId?: number; boxes?: DetectionResult["boxes"]; error?: string; message?: string }) => {
      if (msg.type === "ready") {
        wl.ready = true;
        wl.classes = msg.classes ?? [];
        w = wl;
        currentModelId = modelPath;
        resolve(wl);
      } else if (msg.type === "error") {
        loadError = msg.message ?? "worker 初始化失败";
        reject(new Error(loadError));
      } else if (msg.type === "done") {
        const cb = pending.get(msg.jobId ?? -1);
        pending.delete(msg.jobId ?? -1);
        cb?.({ boxes: msg.boxes ?? [], classes: msg.classes ?? [], error: msg.error });
      }
    });
    worker.on("error", (err) => {
      loadError = err.message;
      reject(err);
    });
    worker.on("exit", (code) => {
      if (!wl.ready) reject(new Error(`worker 提前退出（code=${code}）`));
    });
  });
}

/** 对资产执行检测并写回 detector_payload；无检测器时返回 null（跳过，正常走多模态）。 */
export async function detectAsset(assetId: string, meta?: PackDetectorMeta | null): Promise<DetectionResult | null> {
  const files = listOnnx();
  if (files.length === 0) return null;
  const matched = meta ? files.find((f) => f.sha256 === meta.sha256) : undefined;
  const active = matched ?? files[0];
  if (!active) return null;
  const inputSize = meta?.inputSize ?? 640;
  const wl = await ensureWorker(active.path, inputSize);
  const bitmap = assets.rawBitmap(assetId);
  if (!bitmap) return null;
  const jobId = wl.jobId++;
  const copy = Buffer.from(bitmap.buffer);
  return await new Promise<DetectionResult>((resolve) => {
    wl.pending.set(jobId, (r) => resolve(r));
    const ab = copy.buffer as unknown as ArrayBuffer;
    wl.worker.postMessage({ type: "detect", jobId, width: bitmap.width, height: bitmap.height, bitmap: ab, inputSize }, [ab]);
  });
}

/** 检测 + 落 payload（main 侧两入口共用的收尾）。 */
export async function detectAndAttach(assetId: string, meta?: PackDetectorMeta | null, mappingText?: (r: DetectionResult) => string): Promise<DetectionResult | null> {
  const result = await detectAsset(assetId, meta);
  if (!result) return null;
  const status = detectorStatus(meta);
  const text = mappingText ? mappingText(result) : describeBoxes(result);
  assets.setDetectionPayload(assetId, {
    text,
    boxes: result.boxes.length,
    detectorId: status.activeId ?? "unknown",
    matchesRecommended: status.matchesRecommended,
    classes: result.classes,
  });
  return result;
}

/** 把检测结果文本化喂 LLM（ADR-0012：不展示给用户）。 */
export function describeBoxes(result: DetectionResult): string {
  if (result.boxes.length === 0) {
    return "本地检测器未检出目标（阈值 0.3 以上无框）。";
  }
  const lines = result.boxes.slice(0, 12).map((b) => {
    const [x, y, bw, bh] = b.box;
    return `- classId=${b.classId}（${b.className}）置信 ${b.conf}，位置约 x=${x}, y=${y}, w=${bw}, h=${bh}（原图坐标）`;
  });
  return `本地检测器检出 ${result.boxes.length} 个目标（类别名为原始英文，可能拼写有误）：\n${lines.join("\n")}\n注意：该检测器仅在近景单叶照片上可靠，田间整株照可能高置信度误报——请结合你看到的图像自行校验。`;
}
