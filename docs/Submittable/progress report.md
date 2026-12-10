# METAL Parallel Maze Visualizer - Progress Report

Due Tue, Dec 1, 2026, 4:00 PM.

## 1. Outline and sources

See "paper draft.md" in the same folder. It has the full outline, the list of sources,
and a complete draft of the software section.

## 2. Design and implementation status

The software works. The paper draft's "Software Design and Implementation Status"
section covers the maze format, the four algorithms (BFS, DFS, Dijkstra, A*), how the
Web Workers run them in parallel, and the UI. I've tested it in a real browser:
uploading and pasting mazes, running multiple mazes and panels at once, pausing and
resuming, and switching mazes mid-run. Everything matches independently-checked results
with no errors.

My partner Hayden has joined the project. He is building a maze generator that produces
a bag of randomized mazes of different sizes. I already loosened the maze parser to
accept that kind of input more easily (mazes without explicit start/end markers now
default to the top-left and bottom-right cells, and spaces count as open space).

Where this is going next: on top of running one algorithm per Web Worker, I'm adding a
second layer of parallelism, running a whole bag of mazes across a fixed pool of
workers. This lets me compare a few classic scheduling policies from class: Block
partitioning, Interweave partitioning, and Bag of Tasks (dynamic, self-scheduling). Since
Hayden's mazes vary in size, a fixed static split of work (Block) can leave some workers
idle while others are still busy, and Bag of Tasks should balance that out by handing
each worker a new task only when it finishes its last one. This is the "double
parallelism" part of the project: workers running algorithms in parallel, and a batch of
mazes distributed across those workers in parallel too.

## 3. Timetable

Today is Wednesday, Dec 2, 2026.

| Dates | Plan | Due |
|---|---|---|
| Nov 23 to Dec 1 | Finish and submit this progress report. | Progress Report, Dec 1, 4:00 PM |
| Dec 1 to Dec 6 | Worker pool and the three scheduling policies are built and tested. Import Hayden's generated mazes and run them in a batch. Write the Introduction and Background sections. | None |
| Dec 7 to 10 | Write up the scheduling-policy results. Write the Conclusion. Put the full draft together and proofread. | Draft paper, Dec 10, 4:00 PM |
| Dec 11 to 16 | Revise with instructor feedback. Write the Abstract last. Finish and upload the code. Make and practice the presentation. | None |
| Dec 17 | Submit the final paper, confirm code is uploaded, submit the presentation. | Final, 1:30 PM; presentation 1:30 to 3:30 PM |

## 4. Research-component rubric

Not finalized yet. The assignment says this needs to be agreed with my instructor
before I submit, and that conversation hasn't happened. I'll add the actual rubric once
we've talked.

What the research component will actually cover: comparing how Block, Interweave, and Bag
of Tasks scheduling handle a batch of randomly-sized mazes across a pool of Web
Workers, and measuring whether Bag of Tasks balances the load better than the two
static policies when task sizes vary. I'll bring this description to the instructor
conversation along with the rest of the rubric.
