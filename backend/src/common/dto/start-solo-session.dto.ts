import { IsIn, IsOptional } from 'class-validator';

export class StartSoloSessionDto {
  /**
   * Solo mode (Monetization v3 Phase 1): 'normal' = MC-4 ±Score ladder with
   * powers; 'hardcore' = the ELO mode, free text, zero powers. Omitted by
   * pre-split app versions — they get 'hardcore' (the behavior they shipped
   * with).
   */
  @IsOptional()
  @IsIn(['normal', 'hardcore'])
  mode?: 'normal' | 'hardcore';
}
