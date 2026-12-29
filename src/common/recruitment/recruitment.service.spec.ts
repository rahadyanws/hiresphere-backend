import { LlmService } from '../llm/llm.service';
import { AuditService } from '../audit/audit.service';
import {
  RecruitmentAssessmentError,
  RecruitmentService,
} from './recruitment.service';
import type { RecruitmentAssessmentRequest } from './recruitment.types';

const mockChatCompletion = jest.fn();
const mockAppendEvent = jest.fn();
const mockVerifyChain = jest.fn();
const mockGetEntries = jest.fn();

const mockLlm = {
  chatCompletion: mockChatCompletion,
  getConfigSummary: jest.fn(),
  close: jest.fn(),
} as unknown as LlmService;

const mockAudit = {
  appendEvent: mockAppendEvent,
  verifyChain: mockVerifyChain,
  getEntries: mockGetEntries,
} as unknown as AuditService;

const FAST_TEST_OPTIONS = {
  initialDelayMs: 1,
  maxDelayMs: 5,
  backoffMultiplier: 2,
};

function setupDefaultAuditMocks(): void {
  mockAppendEvent.mockImplementation((entry: Record<string, unknown>) =>
    Promise.resolve({
      ...entry,
      chainIndex: 0,
      entryHash: 'hash-1',
      prevHash: null,
      occurredAt: '2024-01-01T00:00:00.000Z',
      hmacKeyId: null,
      mac: null,
    }),
  );
  mockVerifyChain.mockReturnValue({ valid: true, checkedCount: 1 });
  mockGetEntries.mockReturnValue([]);
}

describe('RecruitmentService', () => {
  let service: RecruitmentService;

  beforeEach(() => {
    jest.clearAllMocks();
    setupDefaultAuditMocks();
    service = new RecruitmentService(mockLlm, mockAudit);
  });

  // ========== Fase 1 tests (kompatibilitas) ==========

  it('menyaring field sensitif dari metadata sebelum disimpan ke audit', async () => {
    mockChatCompletion.mockResolvedValue({
      choices: [{ message: { content: 'Hasil asesmen calon' } }],
    });

    await service.runAssessment({
      candidateId: 'cand-1',
      assessmentType: 'screening',
      jobId: 'job-1',
      prompt: 'Tes prompt',
      actorType: 'system',
      actorId: 'user-1',
    });

    expect(mockChatCompletion).toHaveBeenCalledTimes(1);
    const llmCall = mockChatCompletion.mock.calls[0][0];
    expect(llmCall.model).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');

    expect(mockAppendEvent).toHaveBeenCalledTimes(1);
    const auditCall = mockAppendEvent.mock.calls[0][0];
    expect(auditCall.action).toBe('ai_assessment');
    expect(auditCall.resourceType).toBe('recruitment');
    expect(auditCall.resourceId).toBe('cand-1');
    expect(auditCall.outcome).toBe('success');

    const metadata = auditCall.metadata as Record<string, unknown>;
    expect(JSON.stringify(metadata)).not.toContain('password');
    expect(JSON.stringify(metadata)).not.toContain('token');
    expect(JSON.stringify(metadata)).not.toContain('nik');
    expect(metadata.candidateId).toBe('cand-1');
    expect(metadata.jobId).toBe('job-1');
    expect(metadata.assessmentType).toBe('screening');
  });

  it('error handling tidak membocorkan API key NVIDIA NIM', async () => {
    mockChatCompletion.mockRejectedValue(
      new Error('401: nvapi-secret-key-123 invalid'),
    );

    await expect(
      service.runAssessment({
        candidateId: 'cand-1',
        assessmentType: 'screening',
        jobId: 'job-1',
        prompt: 'Tes prompt',
        actorType: 'system',
      }),
    ).rejects.toThrow();

    expect(mockAppendEvent).toHaveBeenCalledTimes(1);
    const auditCall = mockAppendEvent.mock.calls[0][0];
    expect(auditCall.outcome).toBe('failure');

    try {
      await service.runAssessment({
        candidateId: 'cand-1',
        assessmentType: 'screening',
        jobId: 'job-1',
        prompt: 'Tes prompt',
        actorType: 'system',
      });
    } catch (err) {
      expect(err).toBeInstanceOf(RecruitmentAssessmentError);
      const typedErr = err as RecruitmentAssessmentError;
      expect(typedErr.code).toBe('LLM_API_ERROR');
      expect(typedErr.retryable).toBe(false);
      expect(typedErr.message).not.toContain('nvapi');
      expect(typedErr.message).not.toContain('secret-key-123');
      expect(typedErr.message).toContain('[REDACTED]');
    }
  });

  it('panggilan AuditService.appendEvent sesuai kontrak interaksi', async () => {
    mockChatCompletion.mockResolvedValue({
      choices: [{ message: { content: 'Jawaban dari LLM' } }],
    });
    mockAppendEvent.mockImplementation((entry: Record<string, unknown>) =>
      Promise.resolve({
        ...entry,
        chainIndex: 0,
        entryHash: 'chain-hash-abc',
        prevHash: null,
        occurredAt: '2024-01-01T00:00:00.000Z',
        hmacKeyId: null,
        mac: null,
      }),
    );

    const result = await service.runAssessment({
      candidateId: 'cand-42',
      assessmentType: 'technical',
      jobId: 'job-99',
      prompt: 'Tes teknis',
      actorType: 'user',
      actorId: 'user-42',
    });

    expect(mockAppendEvent).toHaveBeenCalledTimes(1);
    const auditCall = mockAppendEvent.mock.calls[0][0];
    expect(auditCall.actorType).toBe('user');
    expect(auditCall.actorId).toBe('user-42');
    expect(auditCall.action).toBe('ai_assessment');
    expect(auditCall.resourceType).toBe('recruitment');
    expect(auditCall.resourceId).toBe('cand-42');
    expect(auditCall.outcome).toBe('success');

    expect(result.entryHash).toBe('chain-hash-abc');
    expect(result.auditEntryId).toBe('chain-hash-abc');
    expect(result.chainIndex).toBe(0);
    expect(result.llmResponse).toBe('Jawaban dari LLM');
    expect(result.outcome).toBe('success');
    expect(result.auditEntry).toBeDefined();
    expect(result.retriesUsed).toBe(0);
    expect(typeof result.processingTimeMs).toBe('number');
  });

  it('verifikasi rantai HMAC gagal menghasilkan error', async () => {
    mockChatCompletion.mockResolvedValue({
      choices: [{ message: { content: 'Hasil' } }],
    });
    mockVerifyChain.mockReturnValue({
      valid: false,
      checkedCount: 0,
      firstBrokenIndex: 0,
      reason: 'chainIndex mismatch',
    });

    await expect(
      service.runAssessment({
        candidateId: 'cand-1',
        assessmentType: 'screening',
        jobId: 'job-1',
        prompt: 'Tes prompt',
        actorType: 'system',
      }),
    ).rejects.toThrow('Audit chain verification failed');
  });

  // ========== Fase 2: DTO validation ==========

  it('validasi gagal saat candidateId kosong', async () => {
    await expect(
      service.runAssessment({
        candidateId: '',
        assessmentType: 'screening',
        jobId: 'job-1',
        prompt: 'Tes prompt',
        actorType: 'system',
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      retryable: false,
    });
    expect(mockChatCompletion).not.toHaveBeenCalled();
  });

  it('validasi gagal saat assessmentType tidak valid', async () => {
    await expect(
      service.runAssessment({
        candidateId: 'cand-1',
        assessmentType:
          'invalid_type' as RecruitmentAssessmentRequest['assessmentType'],
        jobId: 'job-1',
        prompt: 'Tes prompt',
        actorType: 'system',
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      retryable: false,
    });
    expect(mockChatCompletion).not.toHaveBeenCalled();
  });

  it('validasi gagal saat prompt kosong atau temperature di luar rentang', async () => {
    await expect(
      service.runAssessment({
        candidateId: 'cand-1',
        assessmentType: 'screening',
        jobId: 'job-1',
        prompt: '',
        actorType: 'system',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      service.runAssessment({
        candidateId: 'cand-1',
        assessmentType: 'screening',
        jobId: 'job-1',
        prompt: 'Tes prompt',
        actorType: 'system',
        temperature: 2.5,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('validasi gagal saat idempotencyKey bukan UUID atau modelOverride tidak diizinkan', async () => {
    await expect(
      service.runAssessment({
        candidateId: 'cand-1',
        assessmentType: 'screening',
        jobId: 'job-1',
        prompt: 'Tes prompt',
        actorType: 'system',
        idempotencyKey: 'not-a-uuid',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      service.runAssessment({
        candidateId: 'cand-1',
        assessmentType: 'screening',
        jobId: 'job-1',
        prompt: 'Tes prompt',
        actorType: 'system',
        modelOverride: 'unauthorized/model',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('meneruskan parameter opsional modelOverride, temperature, top_p, dan max_tokens ke LlmService', async () => {
    mockChatCompletion.mockResolvedValue({
      choices: [{ message: { content: 'OK' } }],
    });

    await service.runAssessment(
      {
        candidateId: 'cand-1',
        assessmentType: 'behavioral',
        jobId: 'job-1',
        prompt: 'Tes parameter',
        actorType: 'user',
        actorId: 'hr-1',
        modelOverride: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        temperature: 0.2,
        top_p: 0.9,
        max_tokens: 512,
      },
      {
        allowedModels: ['nvidia/nemotron-3.5-super-vl-120b-a12b'],
      },
    );

    expect(mockChatCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        temperature: 0.2,
        top_p: 0.9,
        max_tokens: 512,
      }),
    );
  });

  // ========== Fase 2: Retry & Timeout Policy ==========

  it('melakukan retry pada transient error (429/503) dan berhasil dengan retriesUsed tercatat', async () => {
    mockChatCompletion
      .mockRejectedValueOnce(new Error('429 Too Many Requests'))
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockResolvedValueOnce({
        choices: [{ message: { content: 'Berhasil setelah retry' } }],
      });

    const result = await service.runAssessment(
      {
        candidateId: 'cand-retry',
        assessmentType: 'technical',
        jobId: 'job-2',
        prompt: 'Tes retry',
        actorType: 'system',
      },
      { ...FAST_TEST_OPTIONS, maxRetries: 3 },
    );

    expect(mockChatCompletion).toHaveBeenCalledTimes(3);
    expect(mockAppendEvent).toHaveBeenCalledTimes(1);
    expect(mockVerifyChain).toHaveBeenCalledTimes(1);
    expect(result.llmResponse).toBe('Berhasil setelah retry');
    expect(result.retriesUsed).toBe(2);
    expect(result.outcome).toBe('success');
  });

  it('melempar RETRY_EXHAUSTED jika transient error melebihi maxRetries', async () => {
    mockChatCompletion.mockRejectedValue(new Error('504 Gateway Timeout'));

    await expect(
      service.runAssessment(
        {
          candidateId: 'cand-exhaust',
          assessmentType: 'screening',
          jobId: 'job-3',
          prompt: 'Tes exhaust',
          actorType: 'system',
        },
        { ...FAST_TEST_OPTIONS, maxRetries: 2 },
      ),
    ).rejects.toMatchObject({
      code: 'RETRY_EXHAUSTED',
      retryable: false,
    });

    expect(mockChatCompletion).toHaveBeenCalledTimes(3);
    expect(mockAppendEvent).toHaveBeenCalledTimes(1);
    expect(mockAppendEvent.mock.calls[0][0].outcome).toBe('failure');
  });

  it('melempar TIMEOUT_ERROR jika panggilan LLM melebihi llmRequestTimeoutMs', async () => {
    mockChatCompletion.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ choices: [{ message: { content: 'late' } }] }),
            100,
          ),
        ),
    );

    await expect(
      service.runAssessment(
        {
          candidateId: 'cand-timeout',
          assessmentType: 'screening',
          jobId: 'job-4',
          prompt: 'Tes timeout',
          actorType: 'system',
        },
        {
          ...FAST_TEST_OPTIONS,
          maxRetries: 0,
          llmRequestTimeoutMs: 10,
          totalOperationTimeoutMs: 200,
        },
      ),
    ).rejects.toMatchObject({
      code: 'TIMEOUT_ERROR',
      retryable: false,
    });
  });

  it('melempar AUDIT_PERSISTENCE_ERROR tanpa retry jika appendEvent gagal', async () => {
    mockChatCompletion.mockResolvedValue({
      choices: [{ message: { content: 'OK' } }],
    });
    mockAppendEvent.mockRejectedValue(new Error('DB write failed'));

    await expect(
      service.runAssessment({
        candidateId: 'cand-audit-err',
        assessmentType: 'screening',
        jobId: 'job-5',
        prompt: 'Tes audit error',
        actorType: 'system',
      }),
    ).rejects.toMatchObject({
      code: 'AUDIT_PERSISTENCE_ERROR',
      retryable: false,
    });

    expect(mockChatCompletion).toHaveBeenCalledTimes(1);
    expect(mockAppendEvent).toHaveBeenCalledTimes(1);
  });

  // ========== Fase 2: Idempotency & Sanitization ==========

  it('idempotencyKey mencegah duplikasi panggilan LLM dan entri audit', async () => {
    const key = '11111111-2222-4333-8444-555555555555';
    mockGetEntries.mockReturnValue([
      {
        chainIndex: 5,
        prevHash: 'prev-5',
        entryHash: 'existing-hash-5',
        occurredAt: '2024-01-01T00:00:00.000Z',
        actorType: 'system',
        actorId: null,
        action: 'ai_assessment',
        resourceType: 'recruitment',
        resourceId: 'cand-idem',
        outcome: 'success',
        metadata: {
          idempotencyKey: key,
          llmResponse: 'Cached LLM response',
        },
        hmacKeyId: null,
        mac: null,
      },
    ]);

    const result = await service.runAssessment({
      candidateId: 'cand-idem',
      assessmentType: 'screening',
      jobId: 'job-6',
      prompt: 'Tes idempotency',
      actorType: 'system',
      idempotencyKey: key,
    });

    expect(mockChatCompletion).not.toHaveBeenCalled();
    expect(mockAppendEvent).not.toHaveBeenCalled();
    expect(result.entryHash).toBe('existing-hash-5');
    expect(result.auditEntryId).toBe('existing-hash-5');
    expect(result.chainIndex).toBe(5);
    expect(result.llmResponse).toBe('Cached LLM response');
    expect(result.retriesUsed).toBe(0);
  });

  it('sanitasi PII dan API key pada metadata respons sebelum disimpan ke audit', async () => {
    mockChatCompletion.mockResolvedValue({
      choices: [
        {
          message: {
            content:
              'Kontak user@example.com atau +62 812 3456 7890, key nvapi-abc123XYZ',
          },
        },
      ],
    });

    await service.runAssessment({
      candidateId: 'cand-pii',
      assessmentType: 'screening',
      jobId: 'job-7',
      prompt: 'Tes sanitasi metadata',
      actorType: 'system',
    });

    const metadata = mockAppendEvent.mock.calls[0][0].metadata as Record<
      string,
      unknown
    >;
    expect(metadata.llmResponse).not.toContain('user@example.com');
    expect(metadata.llmResponse).not.toContain('nvapi-abc123XYZ');
    expect(metadata.llmResponse).toContain('[redacted-email]');
    expect(metadata.llmResponse).toContain('[REDACTED]');
  });
});
