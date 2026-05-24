import { IsNotEmpty, IsString } from 'class-validator';

export class SubmitSessionAnswerDto {
  @IsString()
  @IsNotEmpty()
  questionId!: string;

  @IsString()
  @IsNotEmpty()
  selectedAnswer!: string;
}
