import type { messaging } from 'firebase-admin';

/**
 * Build a successful BatchResponse for `sendEachForMulticast`.
 * @param tokenCount number of tokens that all succeeded
 */
export function fcmSuccessResponse(tokenCount: number): messaging.BatchResponse {
  return {
    successCount: tokenCount,
    failureCount: 0,
    responses: Array.from({ length: tokenCount }, () => ({
      success: true,
      messageId: `msg-${Math.random().toString(36).slice(2)}`,
    })),
  };
}

/**
 * Mixed batch: some succeed, some fail with the given error codes.
 * @param outcomes array of `null` (success) or error code strings
 */
export function fcmMixedResponse(outcomes: (string | null)[]): messaging.BatchResponse {
  const responses = outcomes.map((code) =>
    code === null
      ? { success: true, messageId: `msg-${Math.random().toString(36).slice(2)}` }
      : {
          success: false,
          error: {
            code,
            message: `simulated ${code}`,
          } as unknown as messaging.SendResponse['error'],
        },
  );
  return {
    successCount: responses.filter((r) => r.success).length,
    failureCount: responses.filter((r) => !r.success).length,
    responses: responses as messaging.SendResponse[],
  };
}

/**
 * Multicast call rejects (e.g., FCM network error). Use with mockRejectedValue.
 */
export function fcmNetworkError(message = 'FCM network unreachable'): Error {
  return new Error(message);
}
