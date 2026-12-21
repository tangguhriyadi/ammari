import type postgres from "postgres";
import { assertPassword, assertRoleName, quoteIdent, scramSha256Verifier } from "./app-role";

// The video worker's own database role (docs/plans/hero-carousel-and-product-video.md §3.4, §7).
// The worker parses untrusted uploaded media with ffmpeg, so if it were ever compromised it must
// reach as little as possible: it can read and update `media_videos` (claim, finish, fail) and read
// the two `products` columns it needs to refresh the storefront page (id, slug). Nothing else: no
// INSERT/DELETE, no other table, no default privileges (a later migration's table is NOT granted to
// it), no TRUNCATE/TRIGGER/REFERENCES, not a member of any role. Same idempotent create/alter +
// SCRAM-only password handling as the apps' role (app-role.ts setupAppRole).

export const VIDEO_WORKER_TABLE_GRANTS = [
  { table: "media_videos", privileges: ["SELECT", "UPDATE"], columns: null },
  { table: "products", privileges: ["SELECT"], columns: ["id", "slug"] },
] as const;

export async function setupVideoWorkerRole(sql: postgres.Sql, role: string, password: string | null): Promise<string[]> {
  assertRoleName(role);
  if (password !== null) assertPassword(password);
  const done: string[] = [];
  await sql.begin(async (tx) => {
    const [me] = await tx<{ name: string; db: string }[]>`select current_user as name, current_database() as db`;
    if (me!.name === role) throw new Error(`run this as the table owner, not as ${role}`);
    const [existing] = await tx`select 1 from pg_roles where rolname = ${role}`;
    const quoted = quoteIdent(role);
    const run = (statement: string) => tx.unsafe(statement);
    const attributes = "login nosuperuser nocreatedb nocreaterole noinherit nobypassrls connection limit 6";
    if (!existing) {
      if (password === null) throw new Error(`role ${role} does not exist yet: set VIDEO_WORKER_DB_PASSWORD to create it`);
      await run(`create role ${quoted} ${attributes} password '${scramSha256Verifier(password)}'`);
      done.push(`created role ${role}`);
    } else {
      await run(`alter role ${quoted} ${attributes}`);
      if (password !== null) {
        await run(`alter role ${quoted} password '${scramSha256Verifier(password)}'`);
        done.push(`set a new password for ${role}`);
      }
    }
    const memberships = await tx<{ name: string }[]>`
      select pg_get_userbyid(m.roleid) as name from pg_auth_members m where m.member = (select oid from pg_roles where rolname = ${role})`;
    for (const { name } of memberships) {
      await run(`revoke ${quoteIdent(name)} from ${quoted}`);
      done.push(`removed ${role} from role ${name}`);
    }
    await run(`grant connect on database ${quoteIdent(me!.db)} to ${quoted}`);
    await run(`grant usage on schema public to ${quoted}`);
    await run(`revoke create on schema public from ${quoted}`);
    await run(`revoke all on all tables in schema public from ${quoted}`);
    await run(`revoke all on all sequences in schema public from ${quoted}`);
    await run(`alter default privileges in schema public revoke all on tables from ${quoted}`);
    for (const grant of VIDEO_WORKER_TABLE_GRANTS) {
      const columns = grant.columns ? ` (${grant.columns.map(quoteIdent).join(", ")})` : "";
      await run(`grant ${grant.privileges.join(", ")}${columns} on table ${quoteIdent(grant.table)} to ${quoted}`);
    }
    done.push(`granted ${role}: select, update on media_videos; select (id, slug) on products; nothing else`);
  });
  return done;
}

/** What is wrong with the role, empty when it is exactly as setupVideoWorkerRole leaves it. */
export async function videoWorkerRoleProblems(sql: postgres.Sql, role: string): Promise<string[]> {
  assertRoleName(role);
  const problems: string[] = [];
  const [attributes] = await sql<{ rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolbypassrls: boolean }[]>`
    select rolsuper, rolcreaterole, rolcreatedb, rolbypassrls from pg_roles where rolname = ${role}`;
  if (!attributes) return [`role ${role} does not exist`];
  if (attributes.rolsuper || attributes.rolcreaterole || attributes.rolcreatedb || attributes.rolbypassrls) problems.push(`${role} has elevated role attributes`);
  const [membership] = await sql`select 1 from pg_auth_members where member = (select oid from pg_roles where rolname = ${role})`;
  if (membership) problems.push(`${role} is a member of another role`);
  const tablePrivileges = await sql<{ table_name: string; privilege_type: string }[]>`
    select table_name, privilege_type from information_schema.role_table_grants
    where grantee = ${role} and table_schema = 'public'`;
  for (const row of tablePrivileges) {
    const allowed = VIDEO_WORKER_TABLE_GRANTS.find((grant) => grant.table === row.table_name && grant.columns === null);
    if (!allowed || !(allowed.privileges as readonly string[]).includes(row.privilege_type)) {
      problems.push(`${role} has ${row.privilege_type} on ${row.table_name}`);
    }
  }
  for (const grant of VIDEO_WORKER_TABLE_GRANTS) {
    for (const privilege of grant.privileges) {
      const [ok] = grant.columns
        ? await sql<{ ok: boolean }[]>`
            select bool_and(has_column_privilege(${role}, ${grant.table}, c, ${privilege})) as ok
            from unnest(${grant.columns as unknown as string[]}::text[]) as c`
        : await sql<{ ok: boolean }[]>`select has_table_privilege(${role}, ${grant.table}, ${privilege}) as ok`;
      if (!ok?.ok) problems.push(`${role} lacks ${privilege} on ${grant.table}`);
    }
  }
  return problems;
}
