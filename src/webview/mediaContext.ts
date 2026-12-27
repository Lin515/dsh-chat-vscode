import { createContext } from "react";
import type { MediaFeatures } from "../shared/mediaFeatures";
import { post, subscribe } from "./bridge";
import { createMediaIpc } from "./mediaIpc";

export const MediaContext = createContext<{ features?: MediaFeatures; sessionId?: string }>({});
export const mediaIpc = createMediaIpc({ send: post, listen: subscribe });
