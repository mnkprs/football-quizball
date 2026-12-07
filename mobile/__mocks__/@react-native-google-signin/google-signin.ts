// Jest stand-in: the native module is not there under jest-expo. Set `signIn`'s result per test.
export const GoogleSignin = {
  configure: jest.fn(),
  signIn: jest.fn(),
  signOut: jest.fn(async () => null),
};
