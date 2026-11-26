import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      '{shared,webview/src,src,pi-bridge}/**/*.test.{ts,tsx}',
      'test/**/*.test.ts',
    ],
    environment: 'node',
    // `test/sandbox-teardown.ts`: the suites keep their throwaway folders under one per-run sandbox in the OS
    // temp dir (a ramdisk here), and a worker's own disposal cannot catch a folder that a late async writer
    // re-creates after the worker finished. The run collects those.
    globalSetup: './test/sandbox-teardown.ts',
  },
});
