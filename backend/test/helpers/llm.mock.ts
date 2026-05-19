import type { LlmService } from '../../src/llm/llm.service';

/**
 * Deterministic `LlmService` stub. By default every generator returns the
 * canned object passed via `defaultResponse` (or `{}` if omitted). Specs that
 * exercise prompt-specific branches override the individual method:
 *
 *   const llm = makeLlmMock();
 *   llm.generateStructuredJson.mockResolvedValueOnce({ category: 'PLAYER' });
 */
export function makeLlmMock<T = Record<string, unknown>>(
  defaultResponse: T = {} as T,
  overrides: Partial<jest.Mocked<LlmService>> = {},
): jest.Mocked<Partial<LlmService>> {
  const base = {
    generateStructuredJson: jest.fn().mockResolvedValue(defaultResponse),
    generateStructuredJsonWithWebSearch: jest.fn().mockResolvedValue(defaultResponse),
    generateStructuredJsonWithWebSearchMeta: jest.fn().mockResolvedValue({
      data: defaultResponse,
      groundingMetadata: null,
    }),
  } as unknown as jest.Mocked<Partial<LlmService>>;

  return Object.assign(base, overrides);
}
