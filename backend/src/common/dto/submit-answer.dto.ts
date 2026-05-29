import { IsString, IsOptional, MaxLength } from 'class-validator';

export class SubmitAnswerDto {
  @IsString()
  @MaxLength(500)
  answer: string;

  /**
   * Id of the question being answered. Optional for backward compatibility with
   * app versions that predate per-question submit matching; when present, the
   * server grades against this exact served question instead of the
   * most-recently-served one — so prefetching the next question cannot cause a
   * mis-scored answer or a spurious "No active question" rejection.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  question_id?: string;
}
