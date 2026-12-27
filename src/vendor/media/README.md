# 官方媒体源码

来源为 DeepSeek Harness `dsh-v0.4.0-rc.1`（commit `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`，MIT）。来源锁同时比对固定原文和本地副本，业务适配留在 `src/webview/`。

- [reasoning-translation.ts](<reasoning-translation.ts>) — 展开推理的分段、串行翻译和取消；仅本地化请求类型。
- [reader.ts](<reader.ts>) — 官方朗读全量状态机（分段落点、计划、合成流接收、失败分类与 `loading` / `playing` 相位）；仅本地化类型并把快照存储与结构化错误收敛为最小依赖，试听接口保留但不接扩展入口。
- [pcm-player.ts](<pcm-player.ts>) — 朗读 PCM 解码与播放队列；直接引用同目录 `reader.ts` 的官方 `PcmPlayer` 接口。
- [voice-waveform.tsx](<voice-waveform.tsx>) — 录音波形的 SVG 绘制和刷新；仅适配音量读取类型与扩展样式类。
- [guidance.ts](<guidance.ts>) — 录音提供方选择与可录制判定；摘录官方 `selectedProvider` 与 `canRecord`，函数体保持原文。

官方录音器依赖浏览器麦克风，选区写入依赖官方编辑器；扩展分别由宿主采集和草稿模块负责。官方朗读 `Reader` 由宿主驱动，宿主核验目标并持有计划与合成调用，Webview 只接收经授权的 PCM 和段边界；无需在 Webview 引入另一套连接和配置。能力观察与录音提供方判定同样接在扩展已有的复用连接上，只适配逻辑流恢复，不另建一条 WebSocket。
