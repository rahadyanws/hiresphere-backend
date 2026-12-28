jest.mock('openai', () => {
  const createMock = jest.fn();
  const OpenAIMock = jest.fn().mockImplementation((opts?: any) => ({
    opts,
    chat: { completions: { create: createMock } },
  }));
  OpenAIMock.createMock = createMock;
  return { __esModule: true, default: OpenAIMock };
});

jest.mock('../secrets/secrets.service', () => ({
  SecretsService: jest.fn().mockImplementation(() => ({
    getLlmApiKey: jest.fn(),
  })),
}));

import { SecretsService } from '../secrets/secrets.service';
import { LlmService } from './llm.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const MockedOpenAI = (require('openai') as any).default;

describe('LlmService', () => {
  const mockSecrets = new (SecretsService as any)();

  beforeEach(() => {
    jest.clearAllMocks();
    mockSecrets.getLlmApiKey.mockReturnValue('  nvapi-test-key-123  ');
    MockedOpenAI.createMock.mockReset();
  });

  it('membuat klien OpenAI dengan baseURL NVIDIA NIM dan API key hasil trim', () => {
    const service = new LlmService(mockSecrets);
    expect(MockedOpenAI).toHaveBeenCalledTimes(1);
    const callArgs = MockedOpenAI.mock.calls[0][0];
    expect(callArgs.baseURL).toBe('https://integrate.api.nvidia.com/v1');
    expect(callArgs.apiKey).toBe('nvapi-test-key-123');
    expect(service.getConfigSummary().apiKeySet).toBe(true);
    service.close();
  });

  it('getConfigSummary tidak membocorkan nilai API key', () => {
    const service = new LlmService(mockSecrets);
    const summary = service.getConfigSummary();
    expect(summary.apiKeySet).toBe(true);
    expect(summary.baseURL).toBe('https://integrate.api.nvidia.com/v1');
    expect(summary.model).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
    expect(JSON.stringify(summary)).not.toContain('nvapi-test-key-123');
    service.close();
  });

  it('melempar error yang jelas saat API key kosong', () => {
    mockSecrets.getLlmApiKey.mockReturnValue('   ');
    expect(() => new LlmService(mockSecrets)).toThrow(
      'LLM API key tidak tersedia',
    );
  });

  it('error tidak membocorkan nilai API key', () => {
    mockSecrets.getLlmApiKey.mockReturnValue('   ');
    try {
      new LlmService(mockSecrets);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).not.toContain('nvapi');
      expect(message).not.toContain('key-123');
    }
  });

  it('streamChatCompletion menangani delta.reasoning_content dan delta.content', async () => {
    MockedOpenAI.createMock.mockResolvedValue({
      [Symbol.asyncIterator]: function* () {
        yield {
          id: 'chatcmpl-1',
          object: 'chat.completion.chunk',
          created: 1000,
          model: 'nvidia/nemotron',
          choices: [{ index: 0, delta: { reasoning_content: 'memikirkan...', content: null }, finish_reason: null }],
        };
        yield {
          id: 'chatcmpl-1',
          object: 'chat.completion.chunk',
          created: 1000,
          model: 'nvidia/nemotron',
          choices: [{ index: 0, delta: { content: 'Jawaban akhir', reasoning_content: null }, finish_reason: 'stop' }],
        };
      },
    });

    const service = new LlmService(mockSecrets);
    const results: Array<{ content?: string; reasoning?: string }> = [];
    for await (const part of service.streamChatCompletion({
      messages: [{ role: 'user', content: 'halo' }],
      stream: true,
    })) {
      results.push(part);
    }

    expect(results).toEqual([
      { reasoning: 'memikirkan...' },
      { content: 'Jawaban akhir' },
    ]);
    service.close();
  });

  it('chatCompletion mengirim chat_template_kwargs enable_thinking ke NVIDIA NIM', async () => {
    MockedOpenAI.createMock.mockResolvedValue({ id: 'chatcmpl-1', choices: [] });
    const service = new LlmService(mockSecrets);
    await service.chatCompletion({
      messages: [{ role: 'user', content: 'halo' }],
    });
    const params = MockedOpenAI.createMock.mock.calls[0][0];
    expect(params.chat_template_kwargs).toEqual({ enable_thinking: true });
    expect(params.model).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');
    service.close();
  });
});
