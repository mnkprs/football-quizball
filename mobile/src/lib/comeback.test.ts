import AsyncStorage from '@react-native-async-storage/async-storage';

import { markComebackSeen, readComeback, showComeback } from './comeback';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
// Stand-in for the native module: whether the folder is there is a test's to set.
let mockWebKit = false;
const mockPaths: string[] = [];
jest.mock('expo-file-system', () => ({
  Paths: { document: { parentDirectory: 'file:///container' } },
  Directory: class {
    constructor(...parts: string[]) {
      mockPaths.push(parts.join('/'));
    }
    get exists() {
      return mockWebKit;
    }
  },
}));

beforeEach(async () => {
  await AsyncStorage.clear();
  mockWebKit = false;
  mockPaths.length = 0;
});

describe('showComeback', () => {
  const due = { oldApp: true, seen: false };

  it('shows to a Guest whose phone held the old app and who has not pressed either control', () => {
    expect(showComeback(true, due, null)).toBe(true);
  });

  it('shows nothing while unknown, once seen, without the old app, or to a signed-in player', () => {
    expect(showComeback(true, null, null)).toBe(false);
    expect(showComeback(true, { oldApp: true, seen: true }, null)).toBe(false);
    expect(showComeback(true, { oldApp: false, seen: false }, null)).toBe(false);
    expect(showComeback(false, due, null)).toBe(false);
  });

  it('waits on a visit with the notice strip', () => {
    expect(showComeback(true, due, 'play')).toBe(false);
    expect(showComeback(true, due, 'used')).toBe(false);
  });
});

describe('readComeback', () => {
  it("looks for Library/WebKit in the app's data container", async () => {
    mockWebKit = true;
    await expect(readComeback()).resolves.toEqual({ oldApp: true, seen: false });
    expect(mockPaths).toEqual(['file:///container/Library/WebKit']);
  });

  it('a fresh install has no old app', async () => {
    await expect(readComeback()).resolves.toEqual({ oldApp: false, seen: false });
  });

  it('stays seen once a control was pressed', async () => {
    mockWebKit = true;
    await markComebackSeen();
    expect((await readComeback()).seen).toBe(true);
    expect(mockPaths).toEqual([]);
  });

  it('rejects when the flag cannot be read', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk'));
    await expect(readComeback()).rejects.toThrow('disk');
  });
});
