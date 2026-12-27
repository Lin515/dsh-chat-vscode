# 官方媒体源码

来源为 DeepSeek Harness `dsh-v0.4.0-rc.1`（commit `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`，MIT）。来源锁同时比对固定原文和本地副本，宿主与界面适配留在本目录之外。

- [reasoning-translation.ts](<reasoning-translation.ts>) — 展开推理的分段、串行翻译和取消；仅本地化请求类型。
- [reader.ts](<reader.ts>) — 官方朗读全量状态机（分段落点、计划、合成流接收、失败分类与 `loading` / `playing` 相位）；仅本地化类型并把快照存储与结构化错误收敛为最小依赖，试听接口保留但不接扩展入口。
- [pcm-player.ts](<pcm-player.ts>) — 朗读 PCM 解码与播放队列；直接引用同目录 `reader.ts` 的官方 `PcmPlayer` 接口。
- [voice-waveform.tsx](<voice-waveform.tsx>) — 录音波形的 SVG 绘制和刷新；仅适配音量读取类型与扩展样式类。
- [guidance.ts](<guidance.ts>) — 录音提供方选择与可录制判定；摘录官方 `selectedProvider` 与 `canRecord`，函数体保持原文。

官方录音器依赖浏览器麦克风，选区写入依赖官方编辑器；扩展分别由宿主采集和草稿模块负责。Webview 的 `Reader` 负责调度、播放和续读，宿主独立核验视图、会话、消息和每个计划分段。临时断流后保留播放缓冲和续读落点，同一连接恢复时先重新核验计划；切会话、换连接目标或明确撤销能力时废弃旧授权。能力观察与请求复用扩展已有连接，不另建 WebSocket。
