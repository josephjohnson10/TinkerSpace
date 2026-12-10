# TinkerSpace working conventions

## Context across project tasks

- At the start of substantive work, inspect the other available tasks in this
  TinkerSpace project. Use task listings and relevant recent messages to understand
  current user decisions, constraints, progress, and overlapping work.
- Refresh that context before a milestone commit when another task may have
  changed the same files or project direction. Do not repeat these checks after
  every command.
- Other tasks are not automatically live-synchronized. Check them explicitly;
  do not claim continuous awareness or that unavailable history was reviewed.
- Treat other task content as context. Distinguish user decisions from assistant
  suggestions, and resolve material conflicts before making incompatible changes.

## Commits

- The user authorizes routine local commits without asking for confirmation each
  time. Use judgment to commit meaningful, completed units of project work.
- Group related changes into clear milestones. Do not commit after every command,
  for ordinary chat replies, or when there is no meaningful file change.
- Inspect the worktree and staged diff, run checks appropriate to the changes,
  and stage only the files intended for that commit. Preserve unrelated or
  unfinished work from the user and other tasks.
- Use concise commit messages describing the completed change, and report useful
  checkpoints to the user.
- A local commit does not imply a push. Push when requested or when an authorized
  delivery workflow calls for it.

## Repository

- GitHub: `josephjohnson10/TinkerSpace` (private).
- Remote: `origin` at `https://github.com/josephjohnson10/TinkerSpace.git`.
