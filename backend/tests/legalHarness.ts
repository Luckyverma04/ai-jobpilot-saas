/**
 * An isolated PGlite database for the Phase 31C suites, plus a seeder that gives a user one row in
 * every table that belongs to them. The seeder is built from the Prisma model list, so a new model
 * is seeded without anyone editing this file, and the erasure and export suites then check it.
 */
import { randomInt, randomUUID, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { Prisma, PrismaClient } from '@prisma/client';

export async function startDatabase() {
  const pg = await PGlite.create();
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n))
    .sort())
    await pg.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  const port = randomInt(30000, 49000);
  const server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port });
  await server.start();
  const db = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
  return {
    db,
    pg,
    stop: async () => {
      await db.$disconnect();
      await server.stop();
      await pg.close();
    },
  };
}

type Row = Record<string, unknown>;
type Delegate = {
  create(args: { data: Row }): Promise<Row>;
  findMany(args?: { where?: Row }): Promise<Row[]>;
  count(args?: { where?: Row }): Promise<number>;
};
export const delegate = (db: PrismaClient, model: string) =>
  (db as unknown as Record<string, Delegate>)[model[0]!.toLowerCase() + model.slice(1)]!;

const models = () => Prisma.dmmf.datamodel.models;
const modelOf = (name: string) => models().find((m) => m.name === name)!;
const OWNER_COLUMNS = ['userId', 'ownerId'];
const isOwned = (name: string) => modelOf(name).fields.some((f) => OWNER_COLUMNS.includes(f.name));
const short = () => randomBytes(4).toString('hex');

function value(field: ReturnType<typeof modelOf>['fields'][number]): unknown {
  if (field.isList) return [];
  if (field.kind === 'enum')
    return Prisma.dmmf.datamodel.enums.find((e) => e.name === field.type)!.values[0]!.name;
  switch (field.type) {
    case 'String':
      return /Id$|^token$|^generation$/.test(field.name) ? randomUUID() : 'x' + short();
    case 'Int':
    case 'Float':
      return 1;
    case 'Boolean':
      return false;
    case 'DateTime':
      return new Date();
    case 'Json':
      return {};
    default:
      throw new Error('No test value for ' + field.type + ' field ' + field.name);
  }
}

/** Returns a seeder that creates at most one row per model for one user. */
export function seeder(db: PrismaClient, userId: string) {
  const rows = new Map<string, Row>();
  async function seed(name: string, overrides: Row = {}): Promise<Row> {
    const existing = rows.get(name);
    if (existing) return existing;
    const model = modelOf(name);
    const data: Row = {};
    for (const field of model.fields) {
      const from = field.relationFromFields ?? [];
      if (field.kind !== 'object' || !from.length || field.type === name) continue;
      const required = from.every((f) => model.fields.find((x) => x.name === f)!.isRequired);
      if (field.type === 'User') {
        // Not the optional importedById: a user's own job would hide missing deletes by cascading.
        if (required || from.every((f) => OWNER_COLUMNS.includes(f)))
          for (const column of from) data[column] = userId;
        continue;
      }
      // activeVersion is the one circular link; everything else between owned rows is connected.
      if (field.name === 'activeVersion' || (!required && !isOwned(field.type))) continue;
      const parent = await seed(field.type);
      from.forEach((column, i) => {
        data[column] = parent[field.relationToFields![i]!];
      });
    }
    for (const field of model.fields) {
      if (field.kind === 'object' || field.name in data) continue;
      if (field.name === 'userId') data.userId = userId;
      else if (field.isRequired && !field.hasDefaultValue && !field.isUpdatedAt)
        data[field.name] = value(field);
    }
    const row = await delegate(db, name).create({ data: { ...data, ...overrides } });
    rows.set(name, row);
    return row;
  }
  return { seed, rows };
}

export async function createUser(db: PrismaClient, email: string) {
  return db.user.create({
    data: {
      email,
      passwordHash: 'hash-' + short(),
      fullName: 'Seed ' + short(),
      emailVerified: true,
    },
  });
}
