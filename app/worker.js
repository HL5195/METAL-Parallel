/*
 * Description: Web Worker entry point. Runs exactly one algorithm instance
 * on its own OS thread, genuinely in parallel with every other panel's
 * worker (not just concurrent in the main thread's event loop). Pure
 * computation only -- no DOM access (Workers can't touch it anyway).
 *
 * Referenced METAL: No -- plain from-scratch implementation.
 *
 * Author: Howard Li
 */

importScripts('algorithms.js'); // loads ALGORITHMS into this worker's own scope

// Handles one solve request from the main thread and posts back the result.
// `event.data` is a brand new copy of whatever main.js passed to
// postMessage -- this worker is a totally separate world with its own
// memory, so it was never possible for it to just "see" main.js's objects.
self.onmessage = (event) => {
  const { id, graph, start, end, algorithm } = event.data;
  const fn = ALGORITHMS[algorithm];
  if (!fn) {
    self.postMessage({ id, error: `unknown algorithm: ${algorithm}` });
    return;
  }
  // `graph` crossed postMessage's structured-clone boundary, which drops
  // functions -- vertexRowCol (needed by astar's heuristic) has to be
  // rebuilt here rather than reused from the main thread's copy.
  /*
    It converts a cell number into its position on the grid. 
    You give it a cell number, and it returns that cell's row and column.

    For example, in a maze with 12 columns:

    Cell 0 gives row 0, column 0 (top-left corner).
    Cell 13 gives row 1, column 1.
    Cell 25 gives row 2, column 1.
    A* needs this because it estimates how far each cell is from the exit by
    straight-line distance, which requires knowing each cell's row and column. 
    algorithms.js:137 calls it for that.
  */
  graph.vertexRowCol = (v) => ({ row: Math.floor(v / graph.cols), col: v % graph.cols });
  const t0 = performance.now();
  const result = fn(graph, start, end); // runs to completion, not step-by-step
  const elapsedMs = performance.now() - t0;
  self.postMessage({ id, ...result, elapsedMs });
};
