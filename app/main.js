/*
 * Description: Page orchestration for the simple multi-panel maze
 * visualizer. Each panel spawns its own Worker (see worker.js) so solving
 * genuinely happens on separate OS threads in parallel, not just
 * interleaved in one event loop; this file only handles wiring, drawing,
 * and animating the results each worker sends back.
 *
 * Referenced METAL: No -- plain from-scratch implementation.
 *
 * Author: Howard Li
 */

const panelsEl = document.getElementById('panels');
const speedSlider = document.getElementById('speedSlider');
const uploadTargetSelect = document.getElementById('uploadTarget');

// mazes is an open-ended list, not just two fixed slots -- { [mazeId]: { maze, graph } },
// so you can upload/paste as many mazes as you want and compare them all at once.
let mazes = {};
let nextMazeNumber = 1;
let panels = [];
let nextPanelId = 1;

function mazeIds() {
  return Object.keys(mazes);
}

// Stops any run in progress and puts a panel back into its not-run state --
// shared by maze upload/paste and switching a panel's maze.
function resetPanelRunState(panel) {
  // runId is like a ticket number: bumping it means "any worker reply still
  // on its way back from an older run is now out of date, ignore it" (see
  // the matching check in runPanel below).
  panel.runId++;
  if (panel.timer) clearInterval(panel.timer); // stop any in-progress animation
  panel.timer = null;
  panel.paused = false;
  panel.animIndex = 0;
  panel.result = null;
  panel.visitedSoFar = null;
  panel.currentVertex = null;
  panel.showPath = false;
  panel.pauseBtn.disabled = true;
  panel.pauseBtn.textContent = 'Pause';
  panel.metricsEl.textContent = 'Not run yet.';
  drawPanel(panel);
}

// Rebuilds the upload-target dropdown and every panel's maze dropdown so
// they list exactly the mazes currently loaded, plus a "+ New maze" choice
// on the upload dropdown. Called any time a maze is added.
function refreshAllMazeSelects() {
  const ids = mazeIds();

  const prevTarget = uploadTargetSelect.value;
  uploadTargetSelect.innerHTML =
    ids.map((id) => `<option value="${id}">Maze ${id}</option>`).join('') +
    `<option value="__new__">+ New maze</option>`;
  uploadTargetSelect.value = ids.includes(prevTarget) ? prevTarget : '__new__';

  for (const panel of panels) {
    const sel = panel.el.querySelector('.mazeSelect');
    sel.innerHTML = ids.length
      ? ids.map((id) => `<option value="${id}">Maze ${id}</option>`).join('')
      : `<option value="">No mazes yet</option>`;
    sel.value = panel.mazeKey && ids.includes(panel.mazeKey) ? panel.mazeKey : '';
  }
}

// Parses uploaded/pasted maze text and installs it as a maze. If the upload
// dropdown is pointed at an existing maze, that maze is replaced in place
// (same id, so panels using it just get the new content); if it's set to
// "+ New maze" (or nothing exists yet), a brand new maze slot is created
// instead -- this is what lets you build up a whole list of mazes to
// compare rather than being limited to a fixed couple of slots. Throws
// MazeFormatError (bad grid) or a plain Error (missing S/E) on bad input --
// the caller is expected to show that message to the user.
function loadMazeFromText(text) {
  const maze = parseMazeText(text);
  if (!maze.start || !maze.end) throw new Error('maze text must mark exactly one S (start) and one E (end)');
  const graph = buildAdjacency(maze);

  const target = uploadTargetSelect.value;
  const id = target === '__new__' || !mazes[target] ? String(nextMazeNumber++) : target;
  mazes[id] = { maze, graph };
  refreshAllMazeSelects();
  uploadTargetSelect.value = id; // keep targeting this slot so a quick re-upload replaces it again

  for (const panel of panels) {
    if (panel.mazeKey === id) resetPanelRunState(panel);
  }
}

// Picks a pixel size per cell so any maze size fits in roughly the same canvas footprint.
function cellSizeFor(maze) {
  return Math.max(4, Math.min(24, Math.floor(420 / Math.max(maze.rows, maze.cols))));
}

// Redraws one panel's canvas: background, visited/current/path cell fills,
// start/end markers, then the maze's walls on top. Draws a placeholder
// instead if nothing has been uploaded/pasted into this panel's slot yet.
function drawPanel(panel) {
  const entry = mazes[panel.mazeKey];
  const canvas = panel.canvas;
  if (!entry) {
    canvas.width = 320;
    canvas.height = 60;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#222';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#888';
    ctx.font = '14px sans-serif';
    ctx.fillText(`No maze selected -- upload or paste one above`, 8, 34);
    return;
  }
  const { maze } = entry;
  const size = cellSizeFor(maze);
  canvas.width = maze.cols * size;
  canvas.height = maze.rows * size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#222';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // cell fills from the current animation frame, if any
  if (panel.visitedSoFar) {
    ctx.fillStyle = '#3a6fd1';
    for (const v of panel.visitedSoFar) {
      const { row, col } = mazes[panel.mazeKey].graph.vertexRowCol(v);
      ctx.fillRect(col * size, row * size, size, size);
    }
  }
  if (panel.currentVertex != null) {
    const { row, col } = mazes[panel.mazeKey].graph.vertexRowCol(panel.currentVertex);
    ctx.fillStyle = '#ffb020';
    ctx.fillRect(col * size, row * size, size, size);
  }
  if (panel.showPath && panel.result && panel.result.path) {
    ctx.fillStyle = '#35c46a';
    for (const v of panel.result.path) {
      const { row, col } = mazes[panel.mazeKey].graph.vertexRowCol(v);
      ctx.fillRect(col * size, row * size, size, size);
    }
  }

  // start/end markers
  if (maze.start) { ctx.fillStyle = '#35c46a'; ctx.fillRect(maze.start.col * size, maze.start.row * size, size, size); }
  if (maze.end) { ctx.fillStyle = '#e0486b'; ctx.fillRect(maze.end.col * size, maze.end.row * size, size, size); }

  // walls -- drawn straight from the maze's own isOpenH/isOpenV, so this is
  // the original maze geometry, not an approximation of it
  ctx.strokeStyle = '#eee';
  ctx.lineWidth = Math.max(1, size * 0.15);
  const drawWall = (c1, r1, c2, r2) => {
    ctx.beginPath();
    ctx.moveTo(c1 * size, r1 * size);
    ctx.lineTo(c2 * size, r2 * size);
    ctx.stroke();
  };
  for (let row = 0; row < maze.rows; row++) {
    drawWall(0, row, 0, row + 1); // left border
    for (let col = 0; col < maze.cols - 1; col++) {
      if (!maze.isOpenH(row, col)) drawWall(col + 1, row, col + 1, row + 1);
    }
    drawWall(maze.cols, row, maze.cols, row + 1); // right border
  }
  for (let col = 0; col < maze.cols; col++) drawWall(col, 0, col + 1, 0); // top border
  for (let row = 0; row < maze.rows - 1; row++) {
    for (let col = 0; col < maze.cols; col++) {
      if (!maze.isOpenV(row, col)) drawWall(col, row + 1, col + 1, row + 1);
    }
  }
  for (let col = 0; col < maze.cols; col++) drawWall(col, maze.rows, col + 1, maze.rows); // bottom border
}

// Creates one panel's DOM (maze/algorithm pickers, Run/Pause buttons,
// canvas, metrics), wires up its event listeners, and adds it to `panels`.
function createPanel(mazeKey, algorithm) {
  const id = nextPanelId++;
  const el = document.createElement('div');
  el.className = 'panel';
  el.innerHTML = `
    <button class="remove">x</button>
    <h3>Panel ${id}</h3>
    <label>Maze:
      <select class="mazeSelect"></select>
    </label>
    <label>Algorithm:
      <select class="algoSelect">
        <option value="bfs">BFS</option>
        <option value="dfs">DFS</option>
        <option value="dijkstra">Dijkstra</option>
        <option value="astar">A*</option>
        <option value="astar-manhattan">A* (Manhattan)</option>
      </select>
    </label>
    <button class="runOne">Run</button>
    <button class="pauseOne" disabled>Pause</button>
    <canvas></canvas>
    <div class="metrics">Not run yet.</div>
  `;
  panelsEl.appendChild(el);

  const panel = {
    id,
    mazeKey,
    algorithm,
    el,
    canvas: el.querySelector('canvas'),
    metricsEl: el.querySelector('.metrics'),
    pauseBtn: el.querySelector('.pauseOne'),
    result: null,
    visitedSoFar: null,
    currentVertex: null,
    showPath: false,
    timer: null,
    paused: false,
    animIndex: 0,
    runId: 0, // bumped on every reset/new run so a stale worker reply can be told apart from the current one
  };

  el.querySelector('.algoSelect').value = algorithm;
  el.querySelector('.mazeSelect').addEventListener('change', (e) => {
    panel.mazeKey = e.target.value;
    resetPanelRunState(panel);
  });
  el.querySelector('.algoSelect').addEventListener('change', (e) => { panel.algorithm = e.target.value; });
  el.querySelector('.runOne').addEventListener('click', () => runPanel(panel));
  el.querySelector('.pauseOne').addEventListener('click', () => togglePause(panel));
  el.querySelector('.remove').addEventListener('click', () => {
    panel.runId++; // so a worker reply arriving after removal is ignored
    if (panel.timer) clearInterval(panel.timer);
    panels = panels.filter((p) => p !== panel);
    el.remove();
  });

  panels.push(panel);
  refreshAllMazeSelects(); // populates this panel's (and every other panel's) maze dropdown
  drawPanel(panel);
  return panel;
}

// Spawns a dedicated Worker for this panel and hands it the solve request;
// this is the actual parallel part -- each call runs on its own OS thread.
function runPanel(panel) {
  if (panel.timer) clearInterval(panel.timer); // cancel any previous run's animation
  const myRunId = ++panel.runId; // identifies *this* run, so a stale reply below can be detected
  panel.result = null;
  panel.visitedSoFar = new Set();
  panel.currentVertex = null;
  panel.showPath = false;
  panel.paused = false;
  panel.animIndex = 0;
  panel.pauseBtn.disabled = true;
  panel.pauseBtn.textContent = 'Pause';
  panel.metricsEl.textContent = 'Computing...';

  const entry = mazes[panel.mazeKey];
  if (!entry) {
    panel.metricsEl.textContent = `No maze selected -- upload or paste one above.`;
    return;
  }
  const { maze, graph } = entry;
  if (!maze.start || !maze.end) {
    panel.metricsEl.textContent = `This maze has no start/end to solve.`;
    return;
  }
  const start = graph.vertexIndexOf(maze.start.row, maze.start.col);
  const end = graph.vertexIndexOf(maze.end.row, maze.end.col);

  const worker = new Worker('worker.js'); // separate OS thread, own JS engine
  const t0 = performance.now();
  worker.onmessage = (event) => {
    worker.terminate();
    // the panel may have been reset, re-run, switched to another maze, or
    // removed while this worker was still computing -- if so, its result no
    // longer matches panel.mazeKey's graph, so throw it away instead of
    // animating a mismatched result into the wrong maze.
    if (panel.runId !== myRunId) return;
    panel.wallMs = performance.now() - t0; // includes thread spin-up + message copy, not just compute
    panel.result = event.data;
    panel.pauseBtn.disabled = false;
    startAnimTimer(panel);
  };
  worker.postMessage({
    id: panel.id,
    graph: { rows: graph.rows, cols: graph.cols, adjacency: graph.adjacency }, // structured-clone copy, not shared memory
    start,
    end,
    algorithm: panel.algorithm,
  });
}

// Starts (or resumes, after a pause) the setInterval that reveals
// panel.result.order one chunk at a time. Pausing just clearIntervals this
// timer -- the already-computed result isn't touched, so resuming picks up
// exactly where panel.animIndex left off.
function startAnimTimer(panel) {
  if (panel.timer) clearInterval(panel.timer);
  const { order, found, path, elapsedMs } = panel.result;
  // 1 cell per tick whenever possible, so animation length stays directly
  // proportional to how many cells were visited (an algorithm that explores
  // more of the maze visibly takes longer to animate, which is the point of
  // comparing them side by side). Only chunk for runs big enough that 1/tick
  // would crawl -- 400 comfortably covers every maze size this app allows
  // (up to 60x60 = 3600 cells) without chunking kicking in for ordinary
  // runs and silently reordering which algorithm *looks* slowest.
  const stepsPerTick = Math.max(1, Math.ceil(order.length / 400));
  const delay = Math.max(10, 310 - Number(speedSlider.value) * 28);

  panel.timer = setInterval(() => {
    // reveal the next chunk of already-computed vertices
    for (let k = 0; k < stepsPerTick && panel.animIndex < order.length; k++, panel.animIndex++) {
      panel.visitedSoFar.add(order[panel.animIndex].vertex);
      panel.currentVertex = order[panel.animIndex].vertex;
    }
    drawPanel(panel);
    if (panel.animIndex >= order.length) {
      clearInterval(panel.timer); // animation finished
      panel.timer = null;
      panel.currentVertex = null;
      panel.showPath = found;
      panel.pauseBtn.disabled = true;
      drawPanel(panel);
      // Each metric gets a hover note (the data-tip attribute, shown by CSS).
      // path holds cells including both ends, so moves = cells - 1.
      const lines = [
        [found ? 'Path found' : 'No path',
          'Whether the search reached the end cell.'],
        [`Visited: ${order.length}`,
          'Cells the search fully processed, in order, up to the end cell (or every reachable cell if there is no path). Each cell is counted once.'],
        [`Path length: ${found ? `${path.length - 1} steps` : '-'}`,
          'Number of moves from start to end (up, down, left or right). Each move costs 1.'],
        [`Compute time: ${elapsedMs.toFixed(2)} ms (worker)`,
          'Time the algorithm took to run inside its Web Worker thread, measured once. Small runs are noisy, so treat differences under a few ms as noise.'],
        [`Wall time incl. thread handoff: ${panel.wallMs.toFixed(2)} ms`,
          'Time from starting the worker to getting the result back. Includes creating the thread and copying the maze in and the result out, so it is usually larger than compute time.'],
      ];
      panel.metricsEl.innerHTML = lines
        .map(([text, tip]) => `<span class="tip" data-tip="${tip}">${text}</span>`)
        .join('\n');
    }
  }, delay);
}

// Pauses a running animation (stopping its timer, keeping its progress) or
// resumes a paused one (restarting the timer from where it left off).
function togglePause(panel) {
  if (!panel.result) return; // nothing computed yet, nothing to pause
  if (panel.timer) {
    clearInterval(panel.timer);
    panel.timer = null;
    panel.paused = true;
    panel.pauseBtn.textContent = 'Resume';
  } else if (panel.paused) {
    panel.paused = false;
    panel.pauseBtn.textContent = 'Pause';
    startAnimTimer(panel);
  }
}

document.getElementById('runBtn').addEventListener('click', () => panels.forEach(runPanel));
// A newly added panel defaults to whatever maze was loaded first, if any.
document.getElementById('addPanelBtn').addEventListener('click', () => createPanel(mazeIds()[0] || null, 'bfs'));

// Reads the chosen .txt file and loads it via the upload-target dropdown
// (an existing maze to replace, or "+ New maze" to add another one).
document.getElementById('mazeFileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      loadMazeFromText(reader.result);
    } catch (err) {
      alert(`Could not load maze: ${err.message}`);
    }
  };
  reader.readAsText(file);
  e.target.value = ''; // clear so re-selecting the same file still fires 'change'
});

// Loads whatever maze text is in the paste textarea, the same way a file
// upload does -- textarea content is left in place so it can be tweaked and
// reloaded.
document.getElementById('loadPasteBtn').addEventListener('click', () => {
  const text = document.getElementById('mazePasteInput').value;
  try {
    loadMazeFromText(text);
  } catch (err) {
    alert(`Could not load maze: ${err.message}`);
  }
});

createPanel(null, 'bfs');
createPanel(null, 'dfs');
createPanel(null, 'dijkstra');
createPanel(null, 'astar');

// --- Batch run: a bag of mazes across a worker pool (see scheduler.js) ---
// This is the project's second layer of parallelism. The panels above are
// one worker per algorithm run; this section is many (maze, algorithm)
// tasks spread across a fixed pool of workers, under a chosen scheduling
// policy, so a whole batch can run at once instead of one maze at a time.

const ALL_ALGORITHMS = ['bfs', 'dfs', 'dijkstra', 'astar-manhattan'];
let batchMazeIds = []; // which of `mazes` came in through the batch loader, in load order
let nextTaskId = 1;

// Parses one maze and always installs it as a brand new maze slot (unlike
// loadMazeFromText, which can replace an existing slot) -- batch loading is
// additive, so every file picked becomes its own maze.
function addMazeFromText(text) {
  const maze = parseMazeText(text);
  const graph = buildAdjacency(maze);
  const id = String(nextMazeNumber++);
  mazes[id] = { maze, graph };
  return id;
}

const batchTaskModeSelect = document.getElementById('batchTaskMode');
const batchAlgorithmWrap = document.getElementById('batchAlgorithmPickerWrap');
batchTaskModeSelect.addEventListener('change', () => {
  batchAlgorithmWrap.style.display = batchTaskModeSelect.value === 'oneAlgorithm' ? '' : 'none';
});

document.getElementById('batchFileInput').addEventListener('change', (e) => {
  const files = Array.from(e.target.files);
  if (files.length === 0) return;
  let pending = files.length;
  for (const file of files) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        batchMazeIds.push(addMazeFromText(reader.result));
      } catch (err) {
        alert(`Could not load ${file.name}: ${err.message}`);
      }
      pending--;
      if (pending === 0) {
        refreshAllMazeSelects(); // batch-loaded mazes show up in every panel's picker too
        document.getElementById('batchMazeCount').textContent = `${batchMazeIds.length} mazes loaded`;
      }
    };
    reader.readAsText(file);
  }
  e.target.value = ''; // allow re-picking the same files later
});

// A bag-of-mazes file is one file holding many mazes (see maze.js's
// parseMazeBagText), from Hayden's maze-bag.c. Loading one adds all of its
// mazes to the batch, same as picking several individual files does above.
document.getElementById('batchBagFileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      for (const grid of parseMazeBagText(reader.result)) {
        batchMazeIds.push(addMazeFromText(grid));
      }
    } catch (err) {
      alert(`Could not load ${file.name}: ${err.message}`);
    }
    refreshAllMazeSelects();
    document.getElementById('batchMazeCount').textContent = `${batchMazeIds.length} mazes loaded`;
  };
  reader.readAsText(file);
  e.target.value = ''; // allow re-picking the same file later
});

// Builds one task per maze (or per maze per algorithm, in "all four" mode)
// from whatever's currently in batchMazeIds, in the shape scheduler.js's
// runBatch expects.
function buildBatchTasks() {
  const algorithms = batchTaskModeSelect.value === 'oneAlgorithm'
    ? [document.getElementById('batchAlgorithm').value]
    : ALL_ALGORITHMS;
  const tasks = [];
  for (const mazeId of batchMazeIds) {
    const entry = mazes[mazeId];
    if (!entry) continue; // defensive: maze could in principle be gone by run time
    const { maze, graph } = entry;
    const start = graph.vertexIndexOf(maze.start.row, maze.start.col);
    const end = graph.vertexIndexOf(maze.end.row, maze.end.col);
    for (const algorithm of algorithms) {
      tasks.push({
        taskId: nextTaskId++,
        mazeId,
        mazeLabel: `Maze ${mazeId}`,
        algorithm,
        graph: { rows: graph.rows, cols: graph.cols, adjacency: graph.adjacency },
        start,
        end,
      });
    }
  }
  return tasks;
}

// Builds a flow chart: a Bag of Mazes bar on the left, one box per worker in
// the middle, and a Done bar on the right. playBatchFlowChart then flies one
// numbered chip per task from the Bag to whichever worker it was assigned.
// Each worker gets its own horizontal lane (same y the whole way across), so
// no two workers' chips ever cross paths -- that's what makes it readable
// with several chips in flight at once.
const ALGORITHM_LABELS = { bfs: 'BFS', dfs: 'DFS', dijkstra: 'Dijkstra', astar: 'A*', 'astar-manhattan': 'A* (Manhattan)' };
const FLOW_PLAYBACK_MS = 6000; // real batches take tens of ms; stretched so it's watchable, at speed 1x
const FLOW_FLIGHT_MS = 1100; // how long one bag->worker or worker->done flight takes, at speed 1x
const FLOW_BAG_X = 11; // percent across the chart -- where a lane starts
const FLOW_WORKER_X = 50; // percent across the chart -- where worker boxes sit
const FLOW_DONE_X = 89; // percent across the chart -- where a lane ends
function flowRowY(workerIndex, workerCount) {
  return ((workerIndex + 0.5) / workerCount) * 100;
}
function renderBatchFlowChart(workerCount) {
  const lines = [];
  const workerNodes = [];
  for (let i = 0; i < workerCount; i++) {
    const y = flowRowY(i, workerCount);
    lines.push(`<line x1="${FLOW_BAG_X}" y1="${y}" x2="${FLOW_WORKER_X}" y2="${y}" />`);
    lines.push(`<line x1="${FLOW_WORKER_X}" y1="${y}" x2="${FLOW_DONE_X}" y2="${y}" />`);
    workerNodes.push(`<div class="flowNode flowWorker" style="left:${FLOW_WORKER_X}%;top:${y}%">W${i}</div>`);
  }
  return `<div class="flowChart" id="batchFlowChart">
      <svg class="flowLines" viewBox="0 0 100 100" preserveAspectRatio="none">${lines.join('')}</svg>
      <div class="flowNode flowBag">Bag<br><span class="flowCount" id="flowBagCount">0</span></div>
      ${workerNodes.join('')}
      <div class="flowNode flowDone">Done<br><span class="flowCount" id="flowDoneCount">0</span></div>
    </div>
    <p class="flowNote">Each numbered maze flies from the bag to the worker it's assigned to, pulses while
    that worker solves it, then flies on to Done. Each worker has its own lane, left to right.</p>`;
}

// Reads the Playback speed control. Returns either a number (1 = normal
// speed, 2 = twice as fast, and so on, applied to both the overall playback
// window and each flight) or the string 'instant'.
function readBatchSpeed() {
  const raw = document.getElementById('batchSpeed').value;
  return raw === 'instant' ? 'instant' : Number(raw);
}

// Tracks the flow-chart animation currently playing or paused, if any, so
// the Pause button can freeze every chip exactly where it is (mid-flight,
// pulsing, or fading out) and pick back up later without restarting.
// null between runs/replays, or while speed is 'instant' (nothing to pause).
let flow = null; // { events, phases, elapsed, wallStart, timers, running }

function clearFlowTimers() {
  if (!flow) return;
  flow.timers.forEach(clearTimeout);
  flow.timers = [];
}

// (Re)schedules every event still pending, relative to how much virtual
// playback time has already elapsed -- used both to start a fresh playback
// and to resume one after a pause.
function scheduleFlowEvents() {
  flow.wallStart = performance.now();
  flow.timers = flow.events.map((e) =>
    setTimeout(() => {
      e.run();
      const idx = flow.events.indexOf(e);
      if (idx !== -1) flow.events.splice(idx, 1);
      if (flow.events.length === 0) setBatchPauseButton(false, 'Pause');
    }, e.time - flow.elapsed)
  );
}

// Freezes every chip's CSS animation/transition exactly where it visually is
// right now, so pausing doesn't let anything keep gliding or pulsing.
function freezeFlowChips() {
  for (const [chip, info] of flow.phases) {
    if (info.type === 'flight') {
      chip.style.transition = 'none';
      chip.style.left = getComputedStyle(chip).left;
    } else if (info.type === 'pulse') {
      chip.style.animationPlayState = 'paused';
    } else if (info.type === 'fade') {
      chip.style.transition = 'none';
      chip.style.opacity = getComputedStyle(chip).opacity;
    }
  }
}

// Resumes each chip's animation from its frozen position, over whatever
// playback time that phase has left.
function thawFlowChips() {
  for (const [chip, info] of flow.phases) {
    if (info.type === 'flight') {
      const remaining = Math.max(info.end - flow.elapsed, 20);
      chip.style.transition = `left ${remaining}ms ease-in-out`;
      chip.style.left = `${info.target}%`;
    } else if (info.type === 'pulse') {
      chip.style.animationPlayState = 'running';
    } else if (info.type === 'fade') {
      const remaining = Math.max(info.end - flow.elapsed, 20);
      chip.style.transition = `opacity ${remaining}ms linear`;
      chip.style.opacity = '0';
    }
  }
}

function setBatchPauseButton(enabled, label) {
  const btn = document.getElementById('pauseBatchBtn');
  btn.disabled = !enabled;
  btn.textContent = label;
}

document.getElementById('pauseBatchBtn').addEventListener('click', () => {
  if (!flow || flow.events.length === 0) return;
  if (flow.running) {
    flow.elapsed += performance.now() - flow.wallStart;
    clearFlowTimers();
    freezeFlowChips();
    flow.running = false;
    setBatchPauseButton(true, 'Resume');
  } else {
    thawFlowChips();
    scheduleFlowEvents();
    flow.running = true;
    setBatchPauseButton(true, 'Pause');
  }
});

// Schedules every task's numbered chip: appears at the Bag, flies to its
// worker at its (scaled) start time, pulses there while "computing", then
// flies to Done at its (scaled) end time and fades out. At 'instant' speed,
// skips the animation entirely and jumps straight to the finished counts.
// Must run after the HTML from renderBatchFlowChart is actually in the DOM,
// since it reads node positions and needs transitions to fire.
function playBatchFlowChart(container, results, totalMs, speed) {
  const chart = container.querySelector('#batchFlowChart');
  const bagCount = chart.querySelector('#flowBagCount');
  const doneCount = chart.querySelector('#flowDoneCount');
  const mazeListFor = (workerIndex) => container.querySelector(`.workerMazeList[data-worker="${workerIndex}"]`);

  clearFlowTimers();
  flow = null;
  setBatchPauseButton(false, 'Pause');

  if (speed === 'instant') {
    bagCount.textContent = '0';
    doneCount.textContent = String(results.length);
    const byWorker = {};
    for (const r of results) (byWorker[r.workerIndex] ||= []).push(r.mazeId);
    for (const [workerIndex, mazeIds] of Object.entries(byWorker)) {
      const listEl = mazeListFor(workerIndex);
      if (listEl) listEl.textContent = mazeIds.join(', ');
    }
    return;
  }

  const playbackMs = FLOW_PLAYBACK_MS / speed;
  const flightMs = FLOW_FLIGHT_MS / speed;
  const minComputeMs = 150 / speed; // a floor so even a near-instant task still visibly pulses
  const workerCount = chart.querySelectorAll('.flowWorker').length;
  bagCount.textContent = String(results.length);

  // Real tasks on one worker never overlap -- a worker only starts its next
  // task once the last one replies (see scheduler.js's runNext) -- but after
  // compressing real timestamps down to playbackMs, naive proportional
  // scaling can still land two of that worker's chips on top of each other.
  // So each worker's own tasks are scheduled as a chain here: a task isn't
  // sent out of the Bag at all until the previous task on that same worker
  // has been released (left for Done) -- not just arrived safely after it.
  const schedule = new Map(); // result -> { delay, doneAt }
  const workerFreeAt = new Array(workerCount).fill(-Infinity);
  for (const r of results) {
    const naturalDelay = (r.startMs / totalMs) * playbackMs;
    const delay = Math.max(naturalDelay, workerFreeAt[r.workerIndex]);
    const arrival = delay + flightMs;
    const naturalDoneAt = (r.endMs / totalMs) * playbackMs;
    const doneAt = Math.max(naturalDoneAt, arrival + minComputeMs);
    workerFreeAt[r.workerIndex] = doneAt;
    schedule.set(r, { delay, doneAt });
  }

  // Flattened (not nested) so the Pause button can cancel and reschedule
  // whatever's left without losing track of anything already fired.
  const phases = new Map(); // chip -> what it's currently doing, for freeze/resume
  const events = [];

  results.forEach((r) => {
    const { delay, doneAt } = schedule.get(r);
    const rowY = flowRowY(r.workerIndex, workerCount); // this task's lane never changes y, so it can't cross another worker's lane

    const chip = document.createElement('div');
    chip.className = `flowChip algo-${r.algorithm}`;
    chip.textContent = r.mazeId;
    chip.title = `${r.mazeLabel} · ${ALGORITHM_LABELS[r.algorithm] || r.algorithm} · ${r.wallMs.toFixed(1)} ms`;
    chip.style.left = `${FLOW_BAG_X}%`;
    chip.style.top = `${rowY}%`;
    chart.appendChild(chip);

    events.push({
      time: delay,
      run: () => {
        bagCount.textContent = String(Number(bagCount.textContent) - 1);
        chip.style.transition = `left ${flightMs}ms ease-in-out`;
        chip.style.left = `${FLOW_WORKER_X}%`;
        phases.set(chip, { type: 'flight', target: FLOW_WORKER_X, end: delay + flightMs });
      },
    });
    events.push({
      time: delay + flightMs,
      run: () => {
        chip.classList.add('computing');
        phases.set(chip, { type: 'pulse' });
      },
    });
    events.push({
      time: doneAt,
      run: () => {
        chip.classList.remove('computing');
        chip.style.transition = `left ${flightMs}ms ease-in-out`;
        chip.style.left = `${FLOW_DONE_X}%`;
        phases.set(chip, { type: 'flight', target: FLOW_DONE_X, end: doneAt + flightMs });
      },
    });
    events.push({
      time: doneAt + flightMs,
      run: () => {
        doneCount.textContent = String(Number(doneCount.textContent) + 1);
        chip.classList.add('arrived');
        phases.set(chip, { type: 'fade', end: doneAt + flightMs + 320 });
        const listEl = mazeListFor(r.workerIndex);
        if (listEl) listEl.textContent = listEl.textContent ? `${listEl.textContent}, ${r.mazeId}` : String(r.mazeId);
      },
    });
    events.push({
      time: doneAt + flightMs + 320,
      run: () => {
        chip.remove();
        phases.delete(chip);
      },
    });
  });

  events.sort((a, b) => a.time - b.time);
  flow = { events, phases, elapsed: 0, wallStart: 0, timers: [], running: true };
  scheduleFlowEvents();
  setBatchPauseButton(true, 'Pause');
}

// Holds the most recent batch's results so the Replay button can re-run just
// the flow-chart animation (at whatever speed is currently selected) without
// re-solving every maze.
let lastBatch = null; // { results, workerCount, totalMs, tasks, policy, poolSize }

function renderBatchOutcome(resultsEl, results, pool, totalMs, tasks, policy, poolSize) {
  const failed = results.filter((r) => r.error);
  // The "Mazes:" span starts empty and is filled in one id at a time by
  // playBatchFlowChart, in step with each chip actually arriving at Done --
  // so this list reads out in sync with the animation instead of all at once.
  const perWorkerLines = pool
    .map((pw) => `<li>Worker ${pw.index}: ${pw.tasksRun} tasks, ${pw.busyMs.toFixed(1)} ms busy. ` +
      `Mazes: <span class="workerMazeList" data-worker="${pw.index}"></span></li>`)
    .join('');
  resultsEl.innerHTML =
    `<p>Total time: ${totalMs.toFixed(1)} ms for ${tasks.length} tasks. ` +
    `Policy: ${policy}. Workers: ${poolSize}.</p>` +
    `<ul>${perWorkerLines}</ul>` +
    renderBatchFlowChart(pool.length) +
    (failed.length ? `<p>${failed.length} task(s) failed: ${failed.map((f) => f.error).join('; ')}</p>` : '');
  playBatchFlowChart(resultsEl, results, totalMs, readBatchSpeed());
}

document.getElementById('runBatchBtn').addEventListener('click', () => {
  const resultsEl = document.getElementById('batchResults');
  const tasks = buildBatchTasks();
  if (tasks.length === 0) {
    resultsEl.textContent = 'No mazes loaded yet. Use "Load mazes" above first.';
    return;
  }
  const policy = document.getElementById('batchPolicy').value;
  const poolSize = Math.max(1, Number(document.getElementById('batchWorkerCount').value) || 1);
  resultsEl.textContent = `Running ${tasks.length} tasks across ${poolSize} workers (${policy})...`;

  runBatch(tasks, {
    policy,
    poolSize,
    onDone: (results, pool, totalMs) => {
      lastBatch = { results, workerCount: pool.length, totalMs, tasks, policy, poolSize };
      document.getElementById('replayBatchBtn').disabled = false;
      renderBatchOutcome(resultsEl, results, pool, totalMs, tasks, policy, poolSize);
    },
  });
});

document.getElementById('replayBatchBtn').addEventListener('click', () => {
  if (!lastBatch) return;
  const resultsEl = document.getElementById('batchResults');
  const { results, workerCount, totalMs, tasks, policy, poolSize } = lastBatch;
  const pool = Array.from({ length: workerCount }, (_, i) => ({
    index: i,
    tasksRun: results.filter((r) => r.workerIndex === i).length,
    busyMs: results.filter((r) => r.workerIndex === i).reduce((sum, r) => sum + r.wallMs, 0),
  }));
  renderBatchOutcome(resultsEl, results, pool, totalMs, tasks, policy, poolSize);
});
