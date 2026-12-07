// Jest stand-in: the native module is not there under jest-expo. Set `signInAsync`'s result per test.
export const AppleAuthenticationScope = { FULL_NAME: 0, EMAIL: 1 } as const;
export const signInAsync = jest.fn();
export const isAvailableAsync = jest.fn(async () => true);
