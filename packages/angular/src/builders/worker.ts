import { parentPort, type MessagePort } from 'node:worker_threads';
import type { FrontdoorOptions } from '@front-door/adapter-kit/compiler';
import { analyzeAngular } from '../compiler';

// Runs the analysis for a caller that has to wait for it synchronously (see session.ts).
parentPort!.on('message', ({ root, options, done, port }: { root: string; options: FrontdoorOptions; done: SharedArrayBuffer; port: MessagePort }) => {
  void analyzeAngular(root, options)
    .then(
      (result) => ({ result }),
      (e: Error) => ({ error: e.message }),
    )
    .then((reply) => {
      port.postMessage(reply);
      const flag = new Int32Array(done);
      Atomics.store(flag, 0, 1);
      Atomics.notify(flag, 0);
    });
});
