import { IsNotEmpty, IsString } from 'class-validator';

export class CheckNewsAnswerDto {
  @IsString()
  @IsNotEmpty()
  questionId: string;

  @IsString()
  @IsNotEmpty()
  answer: string;
}
