import { reclaimSandboxes } from './sandbox-folders';

/**
 * vitest's last word, in the process that started the run and after every worker is finished.
 *
 * A worker cannot have it: `afterAll` is the only hook it is guaranteed to reach, its `process.on('exit')` may never
 * fire because the pool terminates it, and a host or extension may still be holding a path it resolved earlier — an
 * append that lands after its file ended re-creates the folder that file had already released. Those folders are
 * this run's own, so this is where they are collected: `reclaimSandboxes(process.pid)` takes what this process named,
 * and whatever a killed worker left behind (dead owner).
 */
export default async function sandboxTeardown(): Promise<() => void> {
  return () => {
    reclaimSandboxes(process.pid);
  };
}
