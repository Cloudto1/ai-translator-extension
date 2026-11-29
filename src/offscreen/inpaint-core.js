/**
 * MI-GAN 补擦字留下的洞。ort 和模型地址由调用方给，离屏页和本地调试页共用这一份。
 * 输入输出都是按通道分平面排的 RGB；模型自己会在洞附近裁一块缩到 512 再贴回，返回整块结果。
 */
export function createInpainter(ort, modelUrl) {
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

  return async function inpaint({ width, height, rgb, mask }) {
    if (rgb.length !== 3 * width * height || mask.length !== width * height) throw new Error('补图输入尺寸不对');
    const session = await getSession();
    // 这份导出不替你挖洞，洞里的颜色会带进结果：送进来前先用插值补个大概的底。
    // 涂黑看着更「标准」，但大块的字洞会被描出一圈黑边、凭空长出东西
    const result = await session.run({
      image: new ort.Tensor('uint8', rgb, [1, 3, height, width]),
      mask: new ort.Tensor('uint8', mask, [1, 1, height, width]),
    });
    return Object.values(result)[0].data;
  };
}
