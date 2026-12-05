// The build this code belongs to: set by vite at build time (vite.config.ts),
// also written to build.json beside it. "dev" when not built by vite.
declare const __BUILD_ID__: string | undefined;
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev';
