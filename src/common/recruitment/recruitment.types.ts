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
