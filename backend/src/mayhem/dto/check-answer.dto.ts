import { IsNotEmpty, IsString } from 'class-validator';

export class CheckAnswerDto {
  @IsString()
  @IsNotEmpty()
  questionId!: string;

  @IsString()
  @IsNotEmpty()
  selectedAnswer!: string;
}
