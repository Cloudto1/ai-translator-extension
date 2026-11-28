# 第三方文件

## manga-detector/detector-v4-s_int8.onnx

- 来源：[ogkalu/comic-text-and-bubble-detector](https://huggingface.co/ogkalu/comic-text-and-bubble-detector)，修订 `16e8a622f91fabc6b5b65c96d32d1183f8843546`，原样复制
- 许可证：Apache-2.0
- SHA-256：`5FE9E4F576E49D4E7E8B0E029D6D3CDC252ABD4694113E1CAE120E62C931EA79`
- 类别：0 气泡，1 气泡里的字，2 气泡外的字。输入 640×640 RGB（只除以 255），另传原图宽高；输出原图像素坐标的框

## ort/

- 来源：npm 包 `onnxruntime-web` 的 `dist/`，用 `node tools/vendor-ort.mjs` 复制
- 许可证：MIT（Copyright (c) Microsoft Corporation）
