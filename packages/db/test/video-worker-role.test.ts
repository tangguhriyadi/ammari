import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setupVideoWorkerRole, videoWorkerRoleProblems } from "../src/ops/video-worker-role";
import { dropScratchDatabase, migrationsFolder, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// The video worker's database role (docs/plans/hero-carousel-and-product-video.md §7): it can claim
// and finish videos and read a product's slug, and nothing else. A scratch database and a
// throwaway random-named role, both dropped afterwards; never `ammari` or `ammari_test`.

const SCRATCH_DATABASE = "ammari_scratch_video_worker_role";
const ROLE = `ammari_scratch_vw_${randomBytes(4).toString("hex")}`;
const PASSWORD = randomBytes(24).toString("hex");

let owner: postgres.Sql;
let worker: postgres.Sql | undefined;

beforeAll(async () => {
  await recreateScratchDatabase(SCRATCH_DATABASE);
  owner = postgres(scratchUrl(SCRATCH_DATABASE), { max: 2, onnotice: () => {} });
  await migrate(drizzle(owner), { migrationsFolder });
}, 60_000);

afterAll(async () => {
  await worker?.end();
  await owner?.end();
  await dropScratchDatabase(SCRATCH_DATABASE);
  const admin = postgres(scratchUrl(SCRATCH_DATABASE).replace(/\/ammari_scratch_video_worker_role/, "/postgres"), { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop role if exists "${ROLE}"`);
  } finally {
    await admin.end();
  }
});

async function refused(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("the statement was accepted although the role must not be able to run it");
}

describe("video worker database role", () => {
  test("creates the role with exactly its grants, idempotently", async () => {
    await expect(setupVideoWorkerRole(owner, ROLE, null)).rejects.toThrow(/does not exist yet/);
    expect(await setupVideoWorkerRole(owner, ROLE, PASSWORD)).toEqual(expect.arrayContaining([`created role ${ROLE}`]));
    await setupVideoWorkerRole(owner, ROLE, null);
    expect(await videoWorkerRoleProblems(owner, ROLE)).toEqual([]);
  });

  test("can claim and finish a video and read a slug; cannot touch anything else", async () => {
    const [fabric] = await owner`insert into fabrics (name) values ('F') returning id`;
    const [product] = await owner`insert into products (name, code, slug, fabric_id, closure, size_mode, base_price) values ('P', 'PP', 'p-slug', ${fabric!.id}, 'front_zip', 'sized', 1) returning id`;
    const [video] = await owner`insert into media_videos (owner_kind, product_id, status, source_key, source_content_type, source_bytes) values ('product', ${product!.id}, 'processing', 'x/video-sources/a/source.mp4', 'video/mp4', 1) returning id`;

    const url = new URL(scratchUrl(SCRATCH_DATABASE));
    url.username = ROLE;
    url.password = PASSWORD;
    worker = postgres(url.toString(), { max: 1, onnotice: () => {} });

    await worker`update media_videos set processing_started_at = now(), attempts = attempts + 1 where id = ${video!.id}`;
    const [slug] = await worker`select slug from products where id = ${product!.id}`;
    expect(slug?.slug).toBe("p-slug");
    expect(await worker`select pg_try_advisory_xact_lock(1, 1) as locked`).toHaveLength(1);

    expect(await refused(() => worker!`select base_price from products`)).toMatch(/permission denied/);
    expect(await refused(() => worker!`select * from orders limit 1`)).toMatch(/permission denied/);
    expect(await refused(() => worker!`select * from staff_users limit 1`)).toMatch(/permission denied/);
    expect(await refused(() => worker!`delete from media_videos`)).toMatch(/permission denied/);
    expect(await refused(() => worker!`insert into media_videos (owner_kind, source_key, source_content_type, source_bytes) values ('hero', 'k', 'video/mp4', 1)`)).toMatch(/permission denied/);
    expect(await refused(() => worker!`truncate media_videos`)).toMatch(/permission denied/);
    expect(await refused(() => worker!`create table x (id int)`)).toMatch(/permission denied/);
  });

  test("an extra grant shows up as a problem", async () => {
    await owner.unsafe(`grant select on orders to "${ROLE}"`);
    expect(await videoWorkerRoleProblems(owner, ROLE)).toEqual([`${ROLE} has SELECT on orders`]);
    await setupVideoWorkerRole(owner, ROLE, null);
    expect(await videoWorkerRoleProblems(owner, ROLE)).toEqual([]);
  });
});
