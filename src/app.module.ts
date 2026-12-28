import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { SecretsModule } from './common/secrets/secrets.module';
import { CryptoModule } from './common/crypto/crypto.module';
import { AuditModule } from './common/audit/audit.module';
import { MessagingModule } from './common/messaging/messaging.module';
import { LlmModule } from './common/llm/llm.module';
import { RecruitmentModule } from './common/recruitment/recruitment.module';

@Module({
  imports: [SecretsModule, CryptoModule, AuditModule, MessagingModule, LlmModule, RecruitmentModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
