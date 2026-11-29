import { DETECT_SIZE, toDetectorInput, readDetections, orderTextBoxes } from '../lib/manga-detect.js';

/**
 * 检测一页并在图上标号。ort 和模型地址由调用方给，离屏页和本地调试页共用这一份。
 * 返回 { boxes, marked }，marked 是标好号的 JPEG data URL；一个框都没有时为空字符串。
 */
export function createDetector(ort, modelUrl) {
  let sessionPromise = null;

  function getSession() {
    if (!sessionPromise) {
      sessionPromise = ort.InferenceSession
        .create(modelUrl, { executionProviders: ['wasm'] })
        .catch((err) => {
          sessionPromise = null;
          throw err;
        });
    }
    return sessionPromise;
  }

  async function detect(dataUrl) {
    const session = await getSession();
    const { canvas, ctx } = await decode(dataUrl);
    const W = canvas.width;
    const H = canvas.height;
    const pixels = ctx.getImageData(0, 0, W, H).data;
    const result = await session.run({
      images: new ort.Tensor('float32', toDetectorInput(pixels, W, H), [1, 3, DETECT_SIZE, DETECT_SIZE]),
      orig_target_sizes: new ort.Tensor('int64', BigInt64Array.from([BigInt(W), BigInt(H)]), [1, 2]),
    });
    const detections = readDetections(
      { labels: result.labels.data, boxes: result.boxes.data, scores: result.scores.data },
      W,
      H,
    );
    const boxes = orderTextBoxes(detections, { spread: W > H * 1.2, aspect: W / H });
    if (!boxes.length) return { boxes, marked: '' };
    drawMarks(canvas, ctx, boxes);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return { boxes, marked: await blobToDataUrl(blob) };
  }
  detect.warm = () => getSession().then(() => {}, () => {});
  return detect;
}

async function decode(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { canvas, ctx };
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** 在图上给每个文字框描边、标号，模型按号读字翻译，不用自己估坐标 */
function drawMarks(canvas, ctx, boxes) {
  const W = canvas.width;
  const H = canvas.height;
  const font = Math.max(16, Math.round(Math.min(W, H) / 36));
  const line = Math.max(2, Math.round(font / 8));
  ctx.lineWidth = line;
  ctx.font = `700 ${font}px Arial, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (const box of boxes) {
    const x0 = box.x0 * W - line;
    const y0 = box.y0 * H - line;
    const x1 = box.x1 * W + line;
    const y1 = box.y1 * H + line;
    ctx.strokeStyle = '#ff1744';
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    const label = String(box.id);
    const tagW = ctx.measureText(label).width + font * 0.5;
    const tagH = font * 1.2;
    // 号码贴在框的右上角外侧，尽量不压住字
    const tx = Math.min(W - tagW, Math.max(0, x1 - tagW / 2));
    const ty = y0 - tagH >= 0 ? y0 - tagH : Math.min(H - tagH, y1);
    ctx.fillStyle = '#ff1744';
    ctx.fillRect(tx, ty, tagW, tagH);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, tx + tagW / 2, ty + tagH / 2);
  }
}
