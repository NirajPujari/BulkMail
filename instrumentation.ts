export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ensureQueueWorkerRunning } = await import("@/lib/email/queue");
    ensureQueueWorkerRunning();
  }
}
