// Jest stand-in: the native module is not there under jest-expo.
export const getCrashlytics = jest.fn(() => ({}));
export const recordError = jest.fn();
