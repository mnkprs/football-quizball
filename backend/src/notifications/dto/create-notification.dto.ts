export class CreateNotificationDto {
  userId: string;
  type: string;
  title: string;
  body: string;
  icon?: string;
  route?: string;
  metadata?: Record<string, unknown>;
  /**
   * If true, suppress push delivery and only write the in-app notification row.
   * Use for events that fire while the user is actively in the app (e.g.,
   * unlocking an achievement during a Solo run, finishing a Duel) where a
   * push would arrive while the result is already on screen.
   */
  skipPush?: boolean;
}
