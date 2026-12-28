import { LlmService } from '../llm/llm.service';
import { AuditService } from '../audit/audit.service';
import { RecruitmentService } from './recruitment.service';

const mockLlm = {
  chatCompletion: jest.fn(),
  getConfigSummary: jest.fn(),
  close: jest.fn(),
} as unknown as LlmService;

const mockAudit = {
  appendEvent: jest.fn(),
  verifyChain: jest.fn(),
} as unknown as AuditService;

describe('RecruitmentService', () => {
  let service: RecruitmentService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new RecruitmentService(mockLlm, mockAudit);
  });

  it('menyaring field sensitif dari metadata sebelum disimpan ke audit', async () => {
    mockLlm.chatCompletion.mockResolvedValue({
      choices: [{ message: { content: 'Hasil asesmen calon' } }],
    });
    mockAudit.appendEvent.mockImplementation((entry: any) => {
      return Promise.resolve({
        ...entry,
        chainIndex: 0,
        entryHash: 'hash-1',
        prevHash: null,
        occurredAt: '2024-01-01T00:00:00.000Z',
        hmacKeyId: null,
        mac: null,
      });
    });
    mockAudit.verifyChain.mockReturnValue({ valid: true, checkedCount: 1 });

    await service.runAssessment({
      candidateId: 'cand-1',
      assessmentType: 'screening',
      jobId: 'job-1',
      prompt: 'Tes prompt',
      actorType: 'system',
      actorId: 'user-1',
    });

    expect(mockLlm.chatCompletion).toHaveBeenCalledTimes(1);
    const llmCall = mockLlm.chatCompletion.mock.calls[0][0];
    expect(llmCall.model).toBe('nvidia/nemotron-3.5-super-vl-120b-a12b');

    expect(mockAudit.appendEvent).toHaveBeenCalledTimes(1);
    const auditCall = mockAudit.appendEvent.mock.calls[0][0];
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
    mockLlm.chatCompletion.mockRejectedValue(new Error('401: nvapi-secret-key-123 invalid'));
    mockAudit.appendEvent.mockImplementation((entry: any) => {
      return Promise.resolve({
        ...entry,
        chainIndex: 0,
        entryHash: 'hash-1',
        prevHash: null,
        occurredAt: '2024-01-01T00:00:00.000Z',
        hmacKeyId: null,
        mac: null,
      });
    });
    mockAudit.verifyChain.mockReturnValue({ valid: true, checkedCount: 1 });

    await expect(
      service.runAssessment({
        candidateId: 'cand-1',
        assessmentType: 'screening',
        jobId: 'job-1',
        prompt: 'Tes prompt',
        actorType: 'system',
      }),
    ).rejects.toThrow();

    expect(mockAudit.appendEvent).toHaveBeenCalledTimes(1);
    const auditCall = mockAudit.appendEvent.mock.calls[0][0];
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
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).not.toContain('nvapi');
      expect(msg).not.toContain('secret-key-123');
      expect(msg).toContain('[REDACTED]');
    }
  });

  it('panggilan AuditService.appendEvent sesuai kontrak interaksi', async () => {
    mockLlm.chatCompletion.mockResolvedValue({
      choices: [{ message: { content: 'Jawaban dari LLM' } }],
    });
    mockAudit.appendEvent.mockImplementation((entry: any) => {
      return Promise.resolve({
        ...entry,
        chainIndex: 0,
        entryHash: 'chain-hash-abc',
        prevHash: null,
        occurredAt: '2024-01-01T00:00:00.000Z',
        hmacKeyId: null,
        mac: null,
      });
    });
    mockAudit.verifyChain.mockReturnValue({ valid: true, checkedCount: 1 });

    const result = await service.runAssessment({
      candidateId: 'cand-42',
      assessmentType: 'technical',
      jobId: 'job-99',
      prompt: 'Tes teknis',
      actorType: 'user',
      actorId: 'user-42',
    });

    expect(mockAudit.appendEvent).toHaveBeenCalledTimes(1);
    const auditCall = mockAudit.appendEvent.mock.calls[0][0];
    expect(auditCall.actorType).toBe('user');
    expect(auditCall.actorId).toBe('user-42');
    expect(auditCall.action).toBe('ai_assessment');
    expect(auditCall.resourceType).toBe('recruitment');
    expect(auditCall.resourceId).toBe('cand-42');
    expect(auditCall.outcome).toBe('success');

    expect(result.entryHash).toBe('chain-hash-abc');
    expect(result.chainIndex).toBe(0);
    expect(result.llmResponse).toBe('Jawaban dari LLM');
    expect(result.outcome).toBe('success');
    expect(result.auditEntry).toBeDefined();
  });

  it('verifikasi rantai HMAC gagal menghasilkan error', async () => {
    mockLlm.chatCompletion.mockResolvedValue({
      choices: [{ message: { content: 'Hasil' } }],
    });
    mockAudit.appendEvent.mockImplementation((entry: any) => {
      return Promise.resolve({
        ...entry,
        chainIndex: 0,
        entryHash: 'hash-1',
        prevHash: null,
        occurredAt: '2024-01-01T00:00:00.000Z',
        hmacKeyId: null,
        mac: null,
      });
    });
    mockAudit.verifyChain.mockReturnValue({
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
});
