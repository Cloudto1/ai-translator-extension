/**
 * 漫画文字检测的前后处理。模型是 ogkalu/comic-text-and-bubble-detector 的 detector-v4-s_int8.onnx（Apache-2.0）：
 * 输入 640×640 RGB，只除以 255、不做均值方差；输出已经换算回原图像素的 [x0, y0, x1, y1]。
 * 不依赖 DOM 和 onnxruntime，方便在 Node 里测试。
 */

export const DETECT_SIZE = 640;
export const DETECT_LABELS = Object.freeze(['bubble', 'text_bubble', 'text_free']);

/** RGBA 像素双线性缩到 640×640，排成 CHW 的 Float32Array */
export function toDetectorInput(rgba, width, height, size = DETECT_SIZE) {
  const out = new Float32Array(3 * size * size);
  const plane = size * size;
  const sx = width / size;
  const sy = height / size;
  for (let y = 0; y < size; y += 1) {
    const fy = Math.min(height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(height - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < size; x += 1) {
      const fx = Math.min(width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(width - 1, x0 + 1);
      const wx = fx - x0;
      const a = (y0 * width + x0) * 4;
      const b = (y0 * width + x1) * 4;
      const c = (y1 * width + x0) * 4;
      const d = (y1 * width + x1) * 4;
      const o = y * size + x;
      for (let ch = 0; ch < 3; ch += 1) {
        const top = rgba[a + ch] * (1 - wx) + rgba[b + ch] * wx;
        const bottom = rgba[c + ch] * (1 - wx) + rgba[d + ch] * wx;
        out[ch * plane + o] = (top * (1 - wy) + bottom * wy) / 255;
      }
    }
  }
  return out;
}

function area(b) {
  return Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
}

function interArea(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * 模型输出 → 相对整张图 0~1 的框。分数不够的丢掉；同类框重叠过半时只留分数高的。
 * labels 可能是 BigInt64Array。
 */
export function readDetections({ labels, boxes, scores }, width, height, { minScore = 0.4 } = {}) {
  const found = [];
  for (let i = 0; i < scores.length; i += 1) {
    const score = Number(scores[i]);
    if (!(score >= minScore)) continue;
    const kind = DETECT_LABELS[Number(labels[i])];
    if (!kind) continue;
    const x0 = Math.max(0, Math.min(1, boxes[i * 4] / width));
    const y0 = Math.max(0, Math.min(1, boxes[i * 4 + 1] / height));
    const x1 = Math.max(0, Math.min(1, boxes[i * 4 + 2] / width));
    const y1 = Math.max(0, Math.min(1, boxes[i * 4 + 3] / height));
    if (x1 - x0 < 0.004 || y1 - y0 < 0.004) continue;
    found.push({ kind, score, x0, y0, x1, y1 });
  }
  found.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const det of found) {
    const dup = kept.some(
      (other) => other.kind === det.kind && interArea(other, det) > 0.5 * Math.min(area(other), area(det)),
    );
    if (!dup) kept.push(det);
  }
  return kept;
}

/** 两个框之间的空隙（按像素比例，aspect = 宽/高），不超过两框较短边的 0.6 倍算挨着 */
function adjacent(a, b, aspect) {
  const gapX = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1)) * aspect;
  const gapY = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
  const side = (box) => Math.min((box.x1 - box.x0) * aspect, box.y1 - box.y0);
  return Math.max(gapX, gapY) <= Math.min(side(a), side(b)) * 0.6;
}

/**
 * 只留文字框，挂上包住它的气泡，按日漫阅读顺序编号（右页先于左页；同一行从右到左，再往下）。
 * 同一个气泡里挨着的几块字合成一个框：一个气泡一句话，模型不会把半句译文对到别的号上。
 * 气泡框里有几块离得远的字，多半是模型把几个相邻气泡圈成了一个，这几块各自排版、不挂气泡。
 * aspect 是原图宽高比。返回 [{ id, kind, x0, y0, x1, y1, bubble }]，id 从 1 开始。
 */
export function orderTextBoxes(detections, { spread = false, aspect = 1 } = {}) {
  const bubbles = detections.filter((det) => det.kind === 'bubble');
  const byBubble = new Map();
  const texts = [];
  for (const det of detections) {
    if (det.kind === 'bubble') continue;
    let owner = null;
    let best = 0;
    for (const candidate of bubbles) {
      const share = interArea(candidate, det) / Math.max(1e-9, area(det));
      if (share > 0.6 && share > best) {
        best = share;
        owner = candidate;
      }
    }
    const box = {
      kind: det.kind,
      x0: det.x0,
      y0: det.y0,
      x1: det.x1,
      y1: det.y1,
      bubble: owner ? { x0: owner.x0, y0: owner.y0, x1: owner.x1, y1: owner.y1 } : null,
    };
    if (owner) {
      if (!byBubble.has(owner)) byBubble.set(owner, []);
      byBubble.get(owner).push(box);
    } else {
      texts.push(box);
    }
  }
  for (const group of byBubble.values()) {
    const clusters = group.map((box) => ({ ...box }));
    for (let merged = true; merged;) {
      merged = false;
      for (let i = 0; i < clusters.length && !merged; i += 1) {
        for (let j = i + 1; j < clusters.length && !merged; j += 1) {
          if (!adjacent(clusters[i], clusters[j], aspect)) continue;
          const [a, b] = [clusters[i], clusters[j]];
          a.x0 = Math.min(a.x0, b.x0);
          a.y0 = Math.min(a.y0, b.y0);
          a.x1 = Math.max(a.x1, b.x1);
          a.y1 = Math.max(a.y1, b.y1);
          clusters.splice(j, 1);
          merged = true;
        }
      }
    }
    if (clusters.length > 1) for (const box of clusters) box.bubble = null;
    texts.push(...clusters);
  }
  const pageOf = (box) => (spread && (box.x0 + box.x1) / 2 < 0.5 ? 1 : 0);
  const sorted = texts.sort((a, b) => {
    const pa = pageOf(a);
    const pb = pageOf(b);
    if (pa !== pb) return pa - pb;
    const rowGap = 0.06;
    const ya = (a.y0 + a.y1) / 2;
    const yb = (b.y0 + b.y1) / 2;
    if (Math.abs(ya - yb) > rowGap) return ya - yb;
    return (b.x0 + b.x1) / 2 - (a.x0 + a.x1) / 2;
  });
  return sorted.map((box, i) => ({ id: i + 1, ...box }));
}
