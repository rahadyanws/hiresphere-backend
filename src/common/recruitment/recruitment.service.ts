import { LlmService } from '../llm/llm.service';
import { AuditService } from '../audit/audit.service';
import { LlmChatCompletionOptions, LlmChatMessage } from '../llm/llm.types';
import {
  AuditActorType,
  AuditEntry,
  AuditEventInput,
  AuditOutcome,
} from '../audit/audit.types';
import {
  RecruitmentAssessmentError as RecruitmentAssessmentErrorShape,
  RecruitmentAssessmentErrorCode,
  RecruitmentAssessmentOptions,
  RecruitmentAssessmentRequest,
  RecruitmentAssessmentResponse,
} from './recruitment.types';

const DEFAULT_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

const DEFAULT_ALLOWED_MODELS: readonly string[] = [DEFAULT_MODEL];

const NVIDIA_API_KEY_PATTERN = /nvapi-[A-Za-z0-9_-]+/g;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_PATTERN = /\+?\d{1,3}[\s-]?\d{3,4}[\s-]?\d{3,4}[\s-]?\d{3,4}/g;

const SENSITIVE_METADATA_KEYS = [
  'password',
  'token',
  'secret',
  'authorization',
  'apikey',
  'api_key',
  'cookie',
  'ssn',
  'nik',
  'access_token',
  'refresh_token',
  'private_key',
];

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_INITIAL_DELAY_MS = 1000;
const DEFAULT_MAX_DELAY_MS = 10000;
const DEFAULT_BACKOFF_MULTIPLIER = 2;
const DEFAULT_LLM_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_TOTAL_OPERATION_TIMEOUT_MS = 120000;

export class RecruitmentAssessmentError
  extends Error
  implements RecruitmentAssessmentErrorShape
{
  readonly code: RecruitmentAssessmentErrorCode;
  readonly retryable: boolean;
  readonly originalErrorType?: string;

  constructor(
    code: RecruitmentAssessmentErrorCode,
    message: string,
    retryable: boolean,
    originalErrorType?: string,
  ) {
    super(message);
    this.name = 'RecruitmentAssessmentError';
    this.code = code;
    this.retryable = retryable;
    this.originalErrorType = originalErrorType;
  }
}

export class RecruitmentService {
  constructor(
    private readonly llm: LlmService,
    private readonly audit: AuditService,
  ) {}

  async runAssessment(
    input: RecruitmentAssessmentRequest,
    options?: RecruitmentAssessmentOptions,
  ): Promise<RecruitmentAssessmentResponse> {
    const startTime = Date.now();
    const maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
    const initialDelayMs = options?.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    const maxDelayMs = options?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
    const backoffMultiplier =
      options?.backoffMultiplier ?? DEFAULT_BACKOFF_MULTIPLIER;
    const llmRequestTimeoutMs =
      options?.llmRequestTimeoutMs ?? DEFAULT_LLM_REQUEST_TIMEOUT_MS;
    const totalOperationTimeoutMs =
      options?.totalOperationTimeoutMs ?? DEFAULT_TOTAL_OPERATION_TIMEOUT_MS;
    const allowedModels = options?.allowedModels ?? DEFAULT_ALLOWED_MODELS;

    this.validateInput(input, allowedModels);

    if (input.idempotencyKey && typeof this.audit.getEntries === 'function') {
      const existing = this.audit.getEntries().find((entry) => {
        const meta = entry.metadata as Record<string, unknown> | undefined;
        return meta?.idempotencyKey === input.idempotencyKey;
      });
      if (existing) {
        const meta = existing.metadata as Record<string, unknown> | undefined;
        const cachedResponse =
          typeof meta?.llmResponse === 'string' ? meta.llmResponse : '';
        return {
          entryHash: existing.entryHash,
          chainIndex: existing.chainIndex,
          llmResponse: cachedResponse,
          auditEntry: existing,
          auditEntryId: existing.entryHash,
          outcome: existing.outcome,
          processingTimeMs: 0,
          retriesUsed: 0,
        };
      }
    }

    const messages: LlmChatMessage[] = [
      {
        role: 'system',
        content:
          'Anda adalah asisten rekrutmen yang membantu menilai calon karyawan.',
      },
      { role: 'user', content: input.prompt },
    ];

    const llmOptions: LlmChatCompletionOptions = {
      model: input.modelOverride ?? DEFAULT_MODEL,
      messages,
      ...(input.temperature !== undefined
        ? { temperature: input.temperature }
        : {}),
      ...(input.top_p !== undefined ? { top_p: input.top_p } : {}),
      ...(input.max_tokens !== undefined
        ? { max_tokens: input.max_tokens }
        : {}),
    };

    let llmResponse = '';
    let retriesUsed = 0;
    let finalError: RecruitmentAssessmentError | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const elapsed = Date.now() - startTime;
      const remainingTotalMs = totalOperationTimeoutMs - elapsed;
      if (remainingTotalMs <= 0) {
        finalError = new RecruitmentAssessmentError(
          'TIMEOUT_ERROR',
          'Total operation timeout exceeded',
          false,
          'total_timeout',
        );
        break;
      }

      const attemptTimeoutMs = Math.min(llmRequestTimeoutMs, remainingTotalMs);

      try {
        const rawResult = await this.withTimeout(
          this.llm.chatCompletion(llmOptions),
          attemptTimeoutMs,
        );
        llmResponse = this.extractText(rawResult);
        finalError = null;
        break;
      } catch (err) {
        const classified = this.classifyLlmError(err);

        if (!classified.retryable) {
          finalError = classified;
          break;
        }

        if (attempt >= maxRetries) {
          finalError =
            classified.code === 'TIMEOUT_ERROR'
              ? new RecruitmentAssessmentError(
                  'TIMEOUT_ERROR',
                  classified.message,
                  false,
                  classified.originalErrorType,
                )
              : new RecruitmentAssessmentError(
                  'RETRY_EXHAUSTED',
                  `Max retries (${maxRetries}) exceeded: ${classified.message}`,
                  false,
                  classified.originalErrorType,
                );
          break;
        }

        const backoffMs = Math.min(
          initialDelayMs * Math.pow(backoffMultiplier, attempt),
          maxDelayMs,
        );
        const remainingAfterFailure =
          totalOperationTimeoutMs - (Date.now() - startTime);
        if (remainingAfterFailure <= backoffMs) {
          finalError = new RecruitmentAssessmentError(
            'TIMEOUT_ERROR',
            'Total operation timeout exceeded before retry',
            false,
            'total_timeout',
          );
          break;
        }

        retriesUsed = attempt + 1;
        await this.delay(backoffMs);
      }
    }

    const outcome: AuditOutcome = finalError ? 'failure' : 'success';
    const persisted = await this.persistAudit(
      input,
      llmResponse,
      outcome,
      finalError,
    );

    const chainResult = this.audit.verifyChain();
    if (!chainResult.valid) {
      throw new RecruitmentAssessmentError(
        'AUDIT_CHAIN_VERIFICATION_ERROR',
        `Audit chain verification failed: ${chainResult.reason ?? 'unknown'}`,
        false,
        'audit_chain',
      );
    }

    if (finalError) {
      throw finalError;
    }

    return {
      entryHash: persisted.entryHash,
      chainIndex: persisted.chainIndex,
      llmResponse,
      auditEntry: persisted,
      auditEntryId: persisted.entryHash,
      outcome,
      processingTimeMs: Date.now() - startTime,
      retriesUsed,
    };
  }

  private validateInput(
    input: RecruitmentAssessmentRequest,
    allowedModels: readonly string[],
  ): void {
    if (
      typeof input.candidateId !== 'string' ||
      input.candidateId.trim().length === 0 ||
      input.candidateId.length > 64
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'candidateId harus diisi dan maksimal 64 karakter',
        false,
        'validation_error',
      );
    }
    if (
      !['screening', 'technical', 'behavioral'].includes(input.assessmentType)
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'assessmentType harus salah satu dari: screening, technical, behavioral',
        false,
        'validation_error',
      );
    }
    if (
      typeof input.jobId !== 'string' ||
      input.jobId.trim().length === 0 ||
      input.jobId.length > 64
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'jobId harus diisi dan maksimal 64 karakter',
        false,
        'validation_error',
      );
    }
    if (
      typeof input.prompt !== 'string' ||
      input.prompt.trim().length === 0 ||
      input.prompt.length > 4000
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'prompt harus diisi dan maksimal 4000 karakter',
        false,
        'validation_error',
      );
    }
    if (!['user', 'system'].includes(input.actorType)) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'actorType harus salah satu dari: user, system',
        false,
        'validation_error',
      );
    }
    if (
      input.actorId !== undefined &&
      input.actorId !== null &&
      (typeof input.actorId !== 'string' ||
        input.actorId.trim().length === 0 ||
        input.actorId.length > 64)
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'actorId harus kosong atau string non-kosong maksimal 64 karakter',
        false,
        'validation_error',
      );
    }
    if (
      input.modelOverride !== undefined &&
      !allowedModels.includes(input.modelOverride)
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'modelOverride tidak termasuk dalam daftar model yang diizinkan',
        false,
        'validation_error',
      );
    }
    if (
      input.temperature !== undefined &&
      (!Number.isFinite(input.temperature) ||
        input.temperature < 0 ||
        input.temperature > 2)
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'temperature harus dalam rentang 0.0 s.d. 2.0',
        false,
        'validation_error',
      );
    }
    if (
      input.top_p !== undefined &&
      (!Number.isFinite(input.top_p) || input.top_p < 0 || input.top_p > 1)
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'top_p harus dalam rentang 0.0 s.d. 1.0',
        false,
        'validation_error',
      );
    }
    if (
      input.max_tokens !== undefined &&
      (!Number.isFinite(input.max_tokens) ||
        input.max_tokens < 1 ||
        input.max_tokens > 16384)
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'max_tokens harus dalam rentang 1 s.d. 16384',
        false,
        'validation_error',
      );
    }
    if (
      input.idempotencyKey !== undefined &&
      input.idempotencyKey !== null &&
      (typeof input.idempotencyKey !== 'string' ||
        !UUID_PATTERN.test(input.idempotencyKey))
    ) {
      throw new RecruitmentAssessmentError(
        'VALIDATION_ERROR',
        'idempotencyKey harus dalam format UUID',
        false,
        'validation_error',
      );
    }
  }

  private classifyLlmError(err: unknown): RecruitmentAssessmentError {
    if (err instanceof RecruitmentAssessmentError) {
      return err;
    }

    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitized = this.sanitizeText(rawMsg);

    if (
      sanitized.includes('401') ||
      sanitized.includes('403') ||
      sanitized.includes('auth_failure')
    ) {
      return new RecruitmentAssessmentError(
        'LLM_API_ERROR',
        `LLM authentication failed: ${sanitized}`,
        false,
        'auth_failure',
      );
    }

    if (
      sanitized.includes('400') ||
      sanitized.includes('404') ||
      sanitized.includes('409') ||
      sanitized.includes('validation_error')
    ) {
      return new RecruitmentAssessmentError(
        'LLM_API_ERROR',
        `LLM request rejected: ${sanitized}`,
        false,
        'client_error',
      );
    }

    if (
      sanitized.includes('429') ||
      sanitized.includes('502') ||
      sanitized.includes('503') ||
      sanitized.includes('504') ||
      sanitized.includes('ETIMEDOUT') ||
      sanitized.includes('ECONNREFUSED')
    ) {
      return new RecruitmentAssessmentError(
        'LLM_API_ERROR',
        `LLM transient error: ${sanitized}`,
        true,
        'transient_error',
      );
    }

    return new RecruitmentAssessmentError(
      'LLM_API_ERROR',
      `LLM assessment failed: ${sanitized}`,
      false,
      'unknown',
    );
  }

  private async persistAudit(
    input: RecruitmentAssessmentRequest,
    llmResponse: string,
    outcome: AuditOutcome,
    error: RecruitmentAssessmentError | null,
  ): Promise<AuditEntry> {
    const rawMetadata: Record<string, unknown> = {
      candidateId: input.candidateId,
      jobId: input.jobId,
      assessmentType: input.assessmentType,
      llmResponseLength: llmResponse.length,
      ...(llmResponse ? { llmResponse } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(error ? { errorCode: error.code } : {}),
    };

    const auditEntry: AuditEventInput = {
      actorType: input.actorType as AuditActorType,
      actorId: input.actorId ?? null,
      action: 'ai_assessment',
      resourceType: 'recruitment',
      resourceId: input.candidateId,
      outcome,
      metadata: this.sanitizeMetadata(rawMetadata),
    };

    try {
      return await this.audit.appendEvent(auditEntry);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new RecruitmentAssessmentError(
        'AUDIT_PERSISTENCE_ERROR',
        `Audit persistence failed: ${this.sanitizeText(rawMsg)}`,
        false,
        'audit_persistence',
      );
    }
  }

  private sanitizeText(value: string): string {
    return value
      .replace(NVIDIA_API_KEY_PATTERN, '[REDACTED]')
      .replace(EMAIL_PATTERN, '[redacted-email]')
      .replace(PHONE_PATTERN, '[redacted-phone]');
  }

  private sanitizeMetadata(
    metadata: Record<string, unknown>,
  ): Record<string, unknown> {
    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(metadata)) {
      const lowerKey = key.toLowerCase();
      if (SENSITIVE_METADATA_KEYS.some((field) => lowerKey.includes(field))) {
        sanitized[key] = '[redacted]';
        continue;
      }
      if (typeof value === 'string') {
        sanitized[key] = this.sanitizeText(value);
      } else {
        sanitized[key] = value;
      }
    }
    return sanitized;
  }

  private async delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<T>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        reject(
          new RecruitmentAssessmentError(
            'TIMEOUT_ERROR',
            'LLM request timeout',
            true,
            'request_timeout',
          ),
        );
      }, ms);
    });

    try {
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    }
  }

  private extractText(result: unknown): string {
    if (typeof result !== 'object' || result === null) {
      return '';
    }
    const choices = (result as { choices?: unknown }).choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      return '';
    }
    const first = choices[0] as { message?: { content?: unknown } } | undefined;
    return typeof first?.message?.content === 'string'
      ? first.message.content
      : '';
  }
}
