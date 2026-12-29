/**
 * Runs once when the web server starts. An update sends SIGUSR2 to the old web
 * container after visitors have moved to the new one, and waits for the
 * "Drained" line before stopping it. SIGTERM (a plain stop) drains too; Next.js
 * then finishes open requests and exits.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { drain } = await import("./lib/shutdown");
  const start = () => {
    void drain(30_000).then((clean) => {
      console.log(clean ? "[Zinq Web] Drained" : "[Zinq Web] Drained (some work was still running)");
    });
  };
  process.on("SIGUSR2", start);
  process.on("SIGTERM", start);
}
