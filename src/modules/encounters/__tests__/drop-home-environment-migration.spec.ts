import * as fs from 'fs';
import * as path from 'path';

const BACKEND_ROOT = path.resolve(__dirname, '../../../..');
const SCHEMA_PATH = path.join(BACKEND_ROOT, 'prisma/schema.prisma');
const MIGRATIONS_DIR = path.join(BACKEND_ROOT, 'prisma/migrations');

describe('Drop encounter_home_environments schema and migration', () => {
  it('removes EncounterHomeEnvironment model from schema.prisma', () => {
    const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
    expect(schema).not.toContain('model EncounterHomeEnvironment');
    expect(schema).not.toContain('encounter_home_environments');
  });

  it('has a migration dropping encounter_home_environments table', () => {
    const dirs = fs.readdirSync(MIGRATIONS_DIR);
    const dropDir = dirs.find((d) => d.includes('drop_encounter_home_environments'));
    expect(dropDir).toBeDefined();
    const sql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, dropDir!, 'migration.sql'),
      'utf8',
    );
    expect(sql).toContain('DROP TABLE');
    expect(sql).toContain('encounter_home_environments');
  });
});
