import runtimeSource from "./visuals-runtime.js?raw";
import gsapSource from "gsap/dist/gsap.min.js?raw";

/** The visuals runtime (plain browser JS) the loader injects into every template frame. */
export const VISUALS_RUNTIME_SOURCE: string = runtimeSource;

/** The GSAP build the loader injects ahead of the runtime (GSAP 3.14.2). */
export const GSAP_SOURCE: string = gsapSource;

/** postMessage `source` the runtime stamps on its messages to the embedding page. */
export const RUNTIME_MESSAGE_SOURCE = "liveavatar-visuals";

export type RuntimeMessage =
  | { source: typeof RUNTIME_MESSAGE_SOURCE; type: "hello" }
  | {
      source: typeof RUNTIME_MESSAGE_SOURCE;
      type: "csp-violation";
      directive: string;
      blocked: string;
      sample: string;
    }
  | { source: typeof RUNTIME_MESSAGE_SOURCE; type: "error"; message: string };
