// Jest stand-in: the native module is not there under jest-expo.
export const getAnalytics = () => ({});
export const logEvent = jest.fn();
export const setUserId = jest.fn(() => Promise.resolve());
