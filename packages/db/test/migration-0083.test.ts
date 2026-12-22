import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { appRoleProblems, setupAppRole } from "../src/ops/app-role";
import { ownerDefaultPermissionKeys, PERMISSIONS, PREDEFINED_ROLES, superAdminDefaultPermissionKeys } from "../src/rbac/permissions";
import { dropScratchDatabase, migrationsFolder, migrationsUpTo, recreateScratchDatabase, scratchUrl } from "./scratch-database";

// Migration 0083 (docs/plans/visitor-analytics.md §5, S1): nine analytics tables and the analytics.view
// permission. Upgrades a database at 0082 on which the apps' own role was already set up (the real
// order: runbook R1 ran long before this migration), then checks:
//   - expand-only: every pre-existing column and constraint is unchanged;
//   - the permission row equals the TS catalog and is granted to super_admin and owner only;
//     re-running the migrator and its own INSERTs is a no-op;
//   - the app role reaches the new tables through default privileges (DML, identity sequences),
//     still without TRUNCATE, and appRoleProblems stays clean;
//   - the CHECKs refuse what the ingest must never write (wrong key length, unknown enums, a
//     product id on a page view, a lowercase country, a salt of the wrong length);
//   - the FKs are ON DELETE CASCADE, so the previous release's deletes never fail on analytics rows.
// A disposable database and a throwaway cluster role of their own, never `ammari` or `ammari_test`.

const SCRATCH_DATABASE = "ammari_scratch_migration_0083";
const APP_ROLE = `ammari_scratch_app_${randomBytes(4).toString("hex")}`;
const PASSWORD = randomBytes(24).toString("hex");

const NEW_TABLES = [
  "analytics_daily",
  "analytics_daily_devices",
  "analytics_daily_locations",
  "analytics_daily_pages",
  "analytics_daily_products",
  "analytics_daily_sources",
  "analytics_events",
  "analytics_order_attribution",
  "analytics_salts",
];

type Client = ReturnType<typeof postgres>;
let owner: Client;
let app: Client;
let upTo0082: string;
let upTo0083: string;
let schemaBefore: unknown[];

const schemaSnapshot = (c: Client) => c`
  select table_name, column_name, data_type, is_nullable, column_default
  from information_schema.columns where table_schema = 'public' and table_name not like 'analytics\\_%'
  union all
  select conrelid::regclass::text, conname, contype::text, pg_get_constraintdef(oid), null
  from pg_constraint where connamespace = 'public'::regnamespace and conrelid::regclass::text not like 'analytics\\_%'
  order by 1, 2`;

const grantsSql = (c: Client) => c`
  select r.key as role from role_permissions rp
  join roles r on r.id = rp.role_id join permissions p on p.id = rp.permission_id
  where p.key = 'analytics.view' order by r.key`;

function referenceInsertStatements(): string[] {
  const sql = readFileSync(path.join(migrationsFolder, "0083_visitor_analytics.sql"), "utf8");
  const statements = sql.split("--> statement-breakpoint").filter((part) => /INSERT INTO "(permissions|role_permissions)"/.test(part));
  expect(statements).toHaveLength(2);
  return statements;
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the statement was accepted although it had to be refused");
}

const key = () => randomBytes(16);
const event = (fields: Record<string, unknown> = {}) => ({
  day: "2026-12-22",
  visitor_key: key(),
  event_type: "page_view",
  path: "/",
  source: "direct",
  device: "mobile",
  browser: "chrome",
  ...fields,
});

function appUrl(): string {
  const url = new URL(scratchUrl(SCRATCH_DATABASE));
  url.username = APP_ROLE;
  url.password = PASSWORD;
  return url.toString();
}

beforeAll(async () => {
  upTo0082 = migrationsUpTo(82);
  upTo0083 = migrationsUpTo(83);
  await recreateScratchDatabase(SCRATCH_DATABASE);
  owner = postgres(scratchUrl(SCRATCH_DATABASE), { max: 2, onnotice: () => {} });
  await migrate(drizzle(owner), { migrationsFolder: upTo0082 });
  // On a real database the system roles and a predefined role exist before 0083.
  await owner`insert into roles (key, name, is_system) values ('super_admin', 'Super Admin', true), ('owner', 'Owner', true) on conflict (key) do nothing`;
  await owner`insert into roles (key, name) values ('finance_test', 'Keuangan') on conflict (key) do nothing`;
  await setupAppRole(owner, APP_ROLE, PASSWORD);
  schemaBefore = await schemaSnapshot(owner);
  await migrate(drizzle(owner), { migrationsFolder: upTo0083 });
  app = postgres(appUrl(), { max: 1, onnotice: () => {} });
}, 60_000);

afterAll(async () => {
  await app?.end();
  await owner?.end();
  for (const dir of [upTo0082, upTo0083]) if (dir) rmSync(dir, { recursive: true, force: true });
  await dropScratchDatabase(SCRATCH_DATABASE);
  const admin = postgres(scratchUrl(SCRATCH_DATABASE).replace(/\/ammari_scratch_migration_0083/, "/postgres"), { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop role if exists "${APP_ROLE}"`);
  } finally {
    await admin.end();
  }
});

describe("0083 is expand-only", () => {
  test("the nine new tables exist and nothing that existed before changed", async () => {
    const tables = await owner<{ table_name: string }[]>`
      select table_name from information_schema.tables where table_schema = 'public' and table_name like 'analytics\\_%' order by table_name`;
    expect(tables.map((row) => row.table_name)).toEqual(NEW_TABLES);
    expect(await schemaSnapshot(owner)).toEqual(schemaBefore);
    const [{ invalid }] = (await owner`select count(*)::int as invalid from pg_constraint where not convalidated`) as unknown as [{ invalid: number }];
    expect(invalid).toBe(0);
  });

  test("both FKs cascade, so an order or product delete never fails on an analytics row", async () => {
    const fks = await owner`
      select conrelid::regclass::text as table, confrelid::regclass::text as references, confdeltype as on_delete
      from pg_constraint where contype = 'f' and conrelid::regclass::text like 'analytics\\_%' order by 1`;
    expect(fks).toEqual([
      { table: "analytics_daily_products", references: "products", on_delete: "c" },
      { table: "analytics_order_attribution", references: "orders", on_delete: "c" },
    ]);
  });
});

describe("0083 permission", () => {
  test("analytics.view equals the TS catalog and goes to super_admin and owner only", async () => {
    const definition = PERMISSIONS.find((permission) => permission.key === "analytics.view");
    expect(definition).toBeDefined();
    const rows = await owner`select key, description, "group" from permissions where key = 'analytics.view'`;
    expect(rows.map((row) => ({ key: row.key, description: row.description, group: row.group }))).toEqual([definition]);
    expect((await grantsSql(owner)).map((row) => row.role)).toEqual(["owner", "super_admin"]);
    expect(superAdminDefaultPermissionKeys()).toContain("analytics.view");
    expect(ownerDefaultPermissionKeys()).toContain("analytics.view");
    for (const role of PREDEFINED_ROLES) expect(role.permissionKeys, role.key).not.toContain("analytics.view");
  });

  test("re-running the migrator and the migration's own INSERTs changes nothing", async () => {
    const before = await grantsSql(owner);
    await migrate(drizzle(owner), { migrationsFolder: upTo0083 });
    for (const statement of referenceInsertStatements()) await owner.unsafe(statement);
    expect(await grantsSql(owner)).toEqual(before);
    expect(await owner`select count(*)::int as n from permissions where key = 'analytics.view'`).toEqual([{ n: 1 }]);
  });
});

describe("0083 grants for the apps' role", () => {
  test("default privileges cover the new tables: DML and identity sequences, no TRUNCATE", async () => {
    expect(await appRoleProblems(owner, APP_ROLE)).toEqual([]);

    const [{ id }] = (await app`insert into analytics_events ${app(event())} returning id`) as unknown as [{ id: string }];
    expect(Number(id)).toBeGreaterThan(0);
    await app`insert into analytics_salts (day, salt) values ('2026-12-22', ${randomBytes(32)})`;
    await app`insert into analytics_daily (day, visitors, sessions, page_views, funnel_view_item, funnel_add_to_cart, funnel_begin_checkout, funnel_purchase, purchases, purchase_revenue)
      values ('2026-12-21', 3, 4, 9, 2, 1, 1, 1, 1, 259000)`;
    await app`insert into analytics_daily_pages (day, path, page_views, visitors) values ('2026-12-21', '/', 5, 3), ('2026-12-21', '(lainnya)', 4, 2)`;
    await app`insert into analytics_daily_sources (day, source, via_link_in_bio, campaign, sessions, visitors, purchases, revenue) values ('2026-12-21', 'instagram', true, '', 2, 2, 1, 259000)`;
    await app`insert into analytics_daily_devices (day, device, browser, sessions) values ('2026-12-21', 'mobile', 'instagram', 2)`;
    await app`insert into analytics_daily_locations (day, country, region, city, sessions) values ('2026-12-21', 'ID', 'West Java', 'Bandung', 2), ('2026-12-21', '', '', '', 1)`;
    expect(await app`select count(*)::int as n from analytics_daily_locations`).toEqual([{ n: 2 }]);

    await app`delete from analytics_events where id = ${id}`;
    await app`delete from analytics_salts where day < '2026-12-23'`;
    for (const table of NEW_TABLES) {
      await expect(app.unsafe(`truncate table "${table}"`), table).rejects.toThrow(/permission denied/);
    }
  });
});

describe("0083 constraints", () => {
  test("raw events: only the shapes the ingest writes are accepted", async () => {
    await owner`insert into analytics_events ${owner(event({ event_type: "view_item", product_id: "00000000-0000-4000-8000-000000000001", path: "/products/gamis-a" }))}`;
    await owner`insert into analytics_events ${owner(event({ country: "ID", region: "West Java", city: "Bandung", utm_source: "ig", utm_medium: "linkinbio", referrer_host: "l.instagram.com", source: "instagram" }))}`;

    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ visitor_key: randomBytes(32) }))}`)).toMatch(/analytics_events_visitor_key_length_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ event_type: "purchase" }))}`)).toMatch(/analytics_events_event_type_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ product_id: "00000000-0000-4000-8000-000000000001" }))}`)).toMatch(/analytics_events_product_id_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ event_type: "add_to_cart" }))}`)).toMatch(/analytics_events_product_id_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ path: "products" }))}`)).toMatch(/analytics_events_path_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ path: `/${"a".repeat(200)}` }))}`)).toMatch(/analytics_events_path_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ source: "link_in_bio" }))}`)).toMatch(/analytics_events_source_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ device: "tv" }))}`)).toMatch(/analytics_events_device_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ browser: "opera" }))}`)).toMatch(/analytics_events_browser_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ country: "id" }))}`)).toMatch(/analytics_events_geo_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ city: "" }))}`)).toMatch(/analytics_events_geo_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ utm_campaign: "x".repeat(101) }))}`)).toMatch(/analytics_events_utm_check/);
    expect(await refusal(() => owner`insert into analytics_events ${owner(event({ referrer_host: "" }))}`)).toMatch(/analytics_events_referrer_host_check/);
  });

  test("salts, attribution and rollups", async () => {
    expect(await refusal(() => owner`insert into analytics_salts (day, salt) values ('2026-12-24', ${randomBytes(16)})`)).toMatch(/analytics_salts_salt_length_check/);
    await owner`insert into analytics_salts (day, salt) values ('2026-12-24', ${randomBytes(32)})`;
    expect(await refusal(() => owner`insert into analytics_salts (day, salt) values ('2026-12-24', ${randomBytes(32)})`)).toMatch(/analytics_salts_pkey/);

    expect(
      await refusal(() => owner`insert into analytics_order_attribution (order_id, visitor_key, day, placed_at) values ('00000000-0000-4000-8000-000000000009', ${key()}, '2026-12-22', now())`),
    ).toMatch(/analytics_order_attribution_order_id_orders_id_fk/);

    expect(
      await refusal(
        () => owner`insert into analytics_daily (day, visitors, sessions, page_views, funnel_view_item, funnel_add_to_cart, funnel_begin_checkout, funnel_purchase, purchases, purchase_revenue)
          values ('2026-12-20', 1, 1, 1, 1, 1, 1, 2, 2, 0)`,
      ),
    ).toMatch(/analytics_daily_counts_check/);
    expect(await refusal(() => owner`insert into analytics_daily_pages (day, path, page_views, visitors) values ('2026-12-20', 'lainnya', 1, 1)`)).toMatch(/analytics_daily_pages_check/);
    expect(
      await refusal(() => owner`insert into analytics_daily_sources (day, source, via_link_in_bio, campaign, sessions, visitors, purchases, revenue) values ('2026-12-20', 'link_in_bio', false, '', 1, 1, 0, 0)`),
    ).toMatch(/analytics_daily_sources_source_check/);
    expect(await refusal(() => owner`insert into analytics_daily_locations (day, country, region, city, sessions) values ('2026-12-20', 'Indonesia', '', '', 1)`)).toMatch(/analytics_daily_locations_check/);
    expect(await refusal(() => owner`insert into analytics_daily_devices (day, device, browser, sessions) values ('2026-12-20', 'mobile', 'chrome', -1)`)).toMatch(/analytics_daily_devices_sessions_check/);
  });
});
