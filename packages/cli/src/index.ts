export * from "@frehilm/ordna-core";

export { runBoard } from "./tui/index.js";
export type { RunBoardOptions } from "./tui/index.js";
export type { BoardRepo } from "./tui/repos.js";
export type { AgentHookConfig, AgentContext } from "./agent.js";
export { loadAgentHook, sendAgent } from "./agent.js";
