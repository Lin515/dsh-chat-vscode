import { createContext } from "react";
import type { MediaFeatures } from "../shared/mediaFeatures";

export const MediaContext = createContext<{ features?: MediaFeatures; sessionId?: string }>({});

// 三类媒体共用一条宿主 IPC：请求 ID 必须在一个视图内跨能力唯一。
let sequence = 0;
export function nextMediaRequestId(): number { return ++sequence; }
