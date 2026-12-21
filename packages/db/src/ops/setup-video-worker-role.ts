import postgres from "postgres";
import { setupVideoWorkerRole, videoWorkerRoleProblems } from "./video-worker-role";

// One-time setup (and password rotation) of the video worker's database role
// (docs/plans/hero-carousel-and-product-video.md §7, runbook step "Video worker DB role"). Run BY
// HAND through the migrator image, as the table owner, exactly like setup-app-role.ts:
//
//   docker run --rm [--network ...] --env-file env/migrator.env -e VIDEO_WORKER_DB_ROLE \
//     -e VIDEO_WORKER_DB_PASSWORD <migrator image> node_modules/.bin/tsx src/ops/setup-video-worker-role.ts
//
// with VIDEO_WORKER_DB_PASSWORD exported in the calling shell only for that command (read from a
// file, never typed on the command line). Idempotent. Never prints the password or a URL.

const url = process.env.DATABASE_URL;
const role = process.env.VIDEO_WORKER_DB_ROLE?.trim() ?? "";
const password = process.env.VIDEO_WORKER_DB_PASSWORD?.trim() || null;
if (!url || role === "") {
  console.error("setup-video-worker-role: DATABASE_URL (the table owner) and VIDEO_WORKER_DB_ROLE must be set");
  process.exit(2);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });
let exitCode = 0;
try {
  for (const line of await setupVideoWorkerRole(sql, role, password)) console.log(`setup-video-worker-role: ${line}`);
  const problems = await videoWorkerRoleProblems(sql, role);
  if (problems.length === 0) console.log(`setup-video-worker-role: PASS ${role} is ready`);
  for (const problem of problems) console.error(`setup-video-worker-role: FAIL ${problem}`);
  if (problems.length > 0) exitCode = 1;
} catch (error) {
  console.error(`setup-video-worker-role: failed: ${(error as Error).message}`);
  exitCode = 2;
} finally {
  await sql.end();
}
process.exit(exitCode);
