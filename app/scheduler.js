/*
 * Description: Runs a batch of solve tasks (maze + algorithm pairs) across a
 * fixed pool of Web Workers, under one of three scheduling policies. This is
 * the second layer of parallelism in the app: the first layer is one worker
 * per panel (see worker.js / main.js); this layer is many tasks spread
 * across many workers at once, so a whole bag of mazes can run in parallel,
 * not just one maze's four algorithms.
 *
 * Referenced METAL: No -- plain from-scratch implementation.
 *
 * Author: Howard Li
 */

// Spawns `size` workers once, so they can be reused for many tasks instead
// of paying worker start-up cost per task (worker.js's onmessage handler is
// already written to answer more than one message, it was just never used
// that way until now).
function createWorkerPool(size) {
  const pool = [];
  for (let i = 0; i < size; i++) {
    pool.push({ index: i, worker: new Worker('worker.js'), tasksRun: 0, busyMs: 0 });
  }
  return pool;
}

function terminatePool(pool) {
  for (const pw of pool) pw.worker.terminate();
}

// Splits `tasks` into one queue per worker, according to the policy. Block
// and Interweave hand out fixed, separate queues up front -- each worker only
// ever sees its own list. Bag of Tasks hands every worker the *same* array
// object: since queue.shift() mutates that one shared array, whichever
// worker asks for a task next gets whatever is still left in it, which is
// exactly dynamic self-scheduling, and it falls out of plain JS array
// aliasing instead of needing its own locking logic.
function buildQueues(tasks, policy, size) {
  if (policy === 'block') {
    const perWorker = Math.ceil(tasks.length / size);
    return Array.from({ length: size }, (_, i) => tasks.slice(i * perWorker, (i + 1) * perWorker));
  }
  if (policy === 'interweave') {
    const queues = Array.from({ length: size }, () => []);
    tasks.forEach((task, i) => queues[i % size].push(task));
    return queues;
  }
  if (policy === 'bagOfTasks') {
    const shared = tasks.slice();
    return Array.from({ length: size }, () => shared);
  }
  throw new Error(`unknown scheduling policy: ${policy}`);
}

// Runs every task in `tasks` across a pool of `poolSize` workers under
// `policy` ('block' | 'interweave' | 'bagOfTasks'). Each task is
// { taskId, mazeId, mazeLabel, algorithm, graph, start, end }, matching what
// worker.js expects plus a little extra bookkeeping carried through to the
// result. Calls onDone(results, pool) once every task has a reply, where
// `pool` still has each worker's tasksRun/busyMs for a per-worker breakdown.
// Returns the pool immediately in case the caller wants to track progress
// before onDone fires (not currently used, but harmless to expose).
function runBatch(tasks, { policy, poolSize, onDone }) {
  const pool = createWorkerPool(poolSize);
  const queues = buildQueues(tasks, policy, poolSize);
  const results = [];
  let activeWorkers = pool.length;
  const batchStart = performance.now();

  pool.forEach((pw, i) => {
    const queue = queues[i];
    const runNext = () => {
      if (queue.length === 0) {
        activeWorkers--;
        if (activeWorkers === 0) {
          terminatePool(pool);
          onDone(results, pool, performance.now() - batchStart);
        }
        return;
      }
      const task = queue.shift();
      const t0 = performance.now();
      const startMs = t0 - batchStart;
      pw.worker.onmessage = (event) => {
        const wallMs = performance.now() - t0;
        pw.tasksRun++;
        pw.busyMs += wallMs;
        results.push({
          ...event.data,
          workerIndex: i,
          wallMs,
          startMs,
          endMs: startMs + wallMs,
          mazeId: task.mazeId,
          mazeLabel: task.mazeLabel,
          algorithm: task.algorithm,
        });
        runNext();
      };
      pw.worker.postMessage({
        id: task.taskId,
        graph: task.graph,
        start: task.start,
        end: task.end,
        algorithm: task.algorithm,
      });
    };
    runNext(); // kicks off this worker's first task; later ones are chained from onmessage
  });

  return pool;
}
