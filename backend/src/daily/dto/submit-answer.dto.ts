import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator';

export class SubmitAnswerDto {
  @IsInt()
  @Min(0)
  question_index: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  answer: string;
}
