import { Module } from '@nestjs/common';
import { GameController } from './game.controller';
import { GameService } from './game.service';
import { LlmModule } from '../llm/llm.module';
import { QuestionsModule } from '../questions/questions.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [LlmModule, QuestionsModule, AuthModule],
  controllers: [GameController],
  providers: [GameService],
})
export class GameModule {}
