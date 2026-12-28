// The intake agent runs on the product site (posture-mobility). This site only calls it.
export const AGENT_URL = (import.meta.env.VITE_AGENT_URL || "https://posture-mobility.vercel.app").replace(/\/$/, "");
