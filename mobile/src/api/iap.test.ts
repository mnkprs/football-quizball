import { api } from '../lib/supabase';
import { creditPack } from './iap';

jest.mock('../lib/supabase', () => ({ api: jest.fn() }));
const mockApi = api as jest.Mock;

test('sends the pack purchase to validate-receipt and returns the reply', async () => {
  const reply = { success: true, purchaseType: 'consumable', points_granted: 210, remaining_points: 260, idempotent: false };
  mockApi.mockResolvedValueOnce(reply);
  await expect(creditPack('stepovr_points_210', '2000000123')).resolves.toEqual(reply);
  expect(mockApi).toHaveBeenCalledWith('/api/subscription/validate-receipt', {
    body: { platform: 'ios', productId: 'stepovr_points_210', transactionId: '2000000123' },
  });
});
