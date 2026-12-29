import type { AuditEntry } from '../audit/audit.types';

export interface RecruitmentAiInput {
  candidateId: string;
  assessmentType: 'screening' | 'technical' | 'behavioral';
  jobId: string;
  prompt: string;
  actorType: 'user' | 'system';
  actorId?: string | null;
}

export interface RecruitmentAiOutput {
  entryHash: string;
  chainIndex: number;
  llmResponse: string;
  auditEntry: AuditEntry;
  outcome: 'success' | 'failure' | 'denied';
}

export interface RecruitmentAssessmentRequest extends RecruitmentAiInput {
  modelOverride?: string;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  idempotencyKey?: string | null;
}

export interface RecruitmentAssessmentResponse extends RecruitmentAiOutput {
  auditEntryId: string;
  processingTimeMs: number;
  retriesUsed: number;
}

export type RecruitmentAssessmentErrorCode =
  | 'VALIDATION_ERROR'
  | 'LLM_API_ERROR'
  | 'AUDIT_PERSISTENCE_ERROR'
  | 'AUDIT_CHAIN_VERIFICATION_ERROR'
  | 'RETRY_EXHAUSTED'
  | 'TIMEOUT_ERROR';

export interface RecruitmentAssessmentError {
  code: RecruitmentAssessmentErrorCode;
  message: string;
  retryable: boolean;
  originalErrorType?: string;
}

export interface RecruitmentAssessmentOptions {
  maxRetries?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  backoffMultiplier?: number;
  llmRequestTimeoutMs?: number;
  totalOperationTimeoutMs?: number;
  allowedModels?: readonly string[];
}
