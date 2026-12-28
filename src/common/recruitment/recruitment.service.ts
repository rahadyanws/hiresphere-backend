import { LlmService } from '../llm/llm.service';
import { AuditService } from '../audit/audit.service';
import {
  LlmChatMessage,
  LlmChatCompletionOptions,
} from '../llm/llm.types';
import {
  AuditActorType,
  AuditEventInput,
  AuditOutcome,
  AuditEntry,
} from '../audit/audit.types';
import {
  RecruitmentAiInput,
  RecruitmentAiOutput,
} from './recruitment.types';

const DEFAULT_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

const NVIDIA_API_KEY_PATTERN = /nvapi-[A-Za-z0-9_-]+/g;

export class RecruitmentService {
  constructor(
    private readonly llm: LlmService,
    private readonly audit: AuditService,
  ) {}

  async runAssessment(input: RecruitmentAiInput): Promise<RecruitmentAiOutput> {
    const messages: LlmChatMessage[] = [
      { role: 'system', content: 'Anda adalah asisten rekrutmen yang membantu menilai calon karyawan.' },
      { role: 'user', content: input.prompt },
    ];

    let llmResponse: string = '';
    let outcome: AuditOutcome = 'success';
    let llmError: Error | null = null;

    try {
      const options: LlmChatCompletionOptions = {
        messages,
        model: DEFAULT_MODEL,
      };
      const result = await this.llm.chatCompletion(options);
      llmResponse = this.extractText(result);
    } catch (err) {
      outcome = 'failure';
      const rawMsg = err instanceof Error ? err.message : String(err);
      const sanitized = rawMsg.replace(NVIDIA_API_KEY_PATTERN, '[REDACTED]');
      llmError = new Error(`LLM assessment failed: ${sanitized}`);
    }

    const auditEntry: AuditEventInput = {
      actorType: input.actorType as AuditActorType,
      actorId: input.actorId ?? null,
      action: 'ai_assessment',
      resourceType: 'recruitment',
      resourceId: input.candidateId,
      outcome,
      metadata: {
        candidateId: input.candidateId,
        jobId: input.jobId,
        assessmentType: input.assessmentType,
        llmResponseLength: llmResponse.length,
      },
    };

    const persisted = await this.audit.appendEvent(auditEntry);

    const chainResult = this.audit.verifyChain();
    if (!chainResult.valid) {
      throw new Error(`Audit chain verification failed: ${chainResult.reason}`);
    }

    if (llmError) {
      throw llmError;
    }

    return {
      entryHash: persisted.entryHash,
      chainIndex: persisted.chainIndex,
      llmResponse,
      auditEntry: persisted,
      outcome,
    };
  }

  private extractText(result: unknown): string {
    const choices = (result as any)?.choices;
    if (choices?.[0]?.message?.content) {
      return choices[0].message.content;
    }
    return '';
  }
}
