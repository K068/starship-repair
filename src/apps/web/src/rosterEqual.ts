// RoomManager compares plain, consistently ordered player snapshots for cache reuse only.
export const isDeepStrictEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
