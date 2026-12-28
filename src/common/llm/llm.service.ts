import OpenAI from 'openai';
import { SecretsService } from '../secrets/secrets.service';
import {
  LlmChatCompletionOptions,
  LlmConfig,
  LlmConfigSummary,
  LlmCreateParams,
  LlmReasoningDelta,
  LlmStreamChunk,
} from './llm.types';

const DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const DEFAULT_TIMEOUT_MS = 30000;

export class LlmService {
  private client: OpenAI;
  private readonly config: LlmConfig & { apiKey: string };
  private readonly apiKeySet: boolean;

  constructor(secrets: SecretsService) {
    const loaded = this.loadConfig(secrets);
    this.config = loaded.config;
    this.apiKeySet = loaded.apiKeySet;
    this.client = new OpenAI({
      apiKey: this.config.apiKey,
      baseURL: this.config.baseURL,
    });
  }

  private loadConfig(secrets: SecretsService): {
    config: LlmConfig & { apiKey: string };
    apiKeySet: boolean;
  } {
    const provider = (process.env
      .LLM_PROVIDER as LlmConfig['provider'] | undefined) ?? 'nim';
    const baseURL = process.env.LLM_BASE_URL ?? DEFAULT_BASE_URL;
    const model = process.env.LLM_MODEL ?? DEFAULT_MODEL;
    const timeoutMs = parseInt(
      process.env.LLM_TIMEOUT_MS ?? String(DEFAULT_TIMEOUT_MS),
      10,
    );

    const rawKey = secrets.getLlmApiKey();
    const apiKey = rawKey ? rawKey.trim() : '';
    if (!apiKey) {
      throw new Error(
        'LLM API key tidak tersedia: atur LLM_API_KEY_FILE (atau NVIDIA_API_KEY_FILE) di secrets',
      );
    }

    return {
      config: { provider, baseURL, model, timeoutMs, apiKey },
      apiKeySet: true,
    };
  }

  async chatCompletion(options: LlmChatCompletionOptions): Promise<unknown> {
    const params = this.buildParams(options);
    const response = await this.client.chat.completions.create(
      params as unknown as Parameters<OpenAI['chat']['completions']['create']>[0],
    );
    return response;
  }

  async *streamChatCompletion(
    options: LlmChatCompletionOptions,
  ): AsyncGenerator<{ content?: string; reasoning?: string }> {
    const params = this.buildParams({ ...options, stream: true });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const stream = await (this.client.chat.completions.create as any)(
      params as unknown as Parameters<OpenAI['chat']['completions']['create']>[0],
    );

    for await (const chunk of stream) {
      const typedChunk = chunk as unknown as LlmStreamChunk;
      const choice = typedChunk.choices?.[0];
      if (!choice) {
        continue;
      }
      const delta = choice.delta as unknown as LlmReasoningDelta;
      if (delta.reasoning_content) {
        yield { reasoning: delta.reasoning_content };
      }
      if (delta.content) {
        yield { content: delta.content };
      }
    }
  }

  getConfigSummary(): LlmConfigSummary {
    return {
      provider: this.config.provider,
      baseURL: this.config.baseURL,
      model: this.config.model,
      timeoutMs: this.config.timeoutMs,
      apiKeySet: this.apiKeySet,
    };
  }

  close(): void {
    this.client = null as unknown as OpenAI;
  }

  private buildParams(options: LlmChatCompletionOptions): LlmCreateParams {
    return {
      model: options.model ?? this.config.model,
      messages: options.messages as LlmCreateParams['messages'],
      temperature: options.temperature,
      top_p: options.top_p,
      max_tokens: options.max_tokens,
      stream: options.stream ?? false,
      seed: options.seed,
      parallel_tool_calls: options.parallel_tool_calls,
      chat_template_kwargs: options.chat_template_kwargs ?? { enable_thinking: true },
    };
  }
}
