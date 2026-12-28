export type LlmProvider = 'openai' | 'nim';

export interface LlmConfig {
  provider: LlmProvider;
  baseURL: string;
  model: string;
  timeoutMs: number;
}

export interface LlmChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | Array<{ type: 'text' | 'image_url'; text?: string; image_url?: { url: string } }>;
}

export interface LlmChatCompletionOptions {
  model?: string;
  messages: LlmChatMessage[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stream?: boolean;
  seed?: number;
  parallel_tool_calls?: boolean;
  chat_template_kwargs?: { enable_thinking?: boolean };
  [key: string]: unknown;
}

export interface LlmReasoningDelta {
  content?: string | null;
  reasoning_content?: string | null;
  role?: 'system' | 'user' | 'assistant' | 'tool' | null;
  tool_calls?: unknown;
}

export interface LlmChoiceDelta {
  index: number;
  delta: LlmReasoningDelta;
  finish_reason?: string | null;
}

export interface LlmStreamChunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: LlmChoiceDelta[];
}

export interface LlmConfigSummary {
  provider: LlmProvider;
  baseURL: string;
  model: string;
  timeoutMs: number;
  apiKeySet: boolean;
}

export interface LlmCreateParams {
  model?: string;
  messages: unknown;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stream?: boolean;
  seed?: number;
  parallel_tool_calls?: boolean;
  chat_template_kwargs?: { enable_thinking?: boolean };
  [key: string]: unknown;
}
