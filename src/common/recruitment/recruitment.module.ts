import { Module, Global } from '@nestjs/common';
import { RecruitmentService } from './recruitment.service';
import { LlmModule } from '../llm/llm.module';
import { AuditModule } from '../audit/audit.module';
import { SecretsModule } from '../secrets/secrets.module';

@Global()
@Module({
  imports: [LlmModule, AuditModule, SecretsModule],
  providers: [RecruitmentService],
  exports: [RecruitmentService],
})
export class RecruitmentModule {}
