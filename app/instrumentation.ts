// Runs once when the server starts.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // crash alerts must go out on time even when no request comes in
  const { armFalls } = await import('./lib/crash');
  armFalls();
  // finished long plans are deleted on time even when nobody plans
  const { armPlanSweep } = await import('./lib/planJobs');
  armPlanSweep();
  // with several copies of the app: hear the group-ride positions the others get
  const { listenForPositions } = await import('./lib/groupPos');
  listenForPositions();
}
