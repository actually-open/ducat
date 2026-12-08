// Scaffold a TypeORM migration and add it to src/migrations/index.ts.
//   pnpm migrate:create AddInvoices
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const name = process.argv[2];
if (!name || !/^[A-Z][A-Za-z0-9]*$/.test(name)) {
  console.error('Give the migration a name in PascalCase, for example: pnpm migrate:create AddInvoices');
  process.exit(1);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'migrations');
const timestamp = Date.now();
const className = `${name}${timestamp}`;
const file = `${timestamp}-${name}`;

writeFileSync(
  join(dir, `${file}.ts`),
  `import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ${className} implements MigrationInterface {
  name = '${className}';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(\`\`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(\`\`);
  }
}
`,
);

const indexPath = join(dir, 'index.ts');
const index = readFileSync(indexPath, 'utf8');
const imports = [...index.matchAll(/^import .*;$/gm)];
const lastImport = imports.at(-1);
const list = /(export const migrations\b.*= \[)([^\]]*)(\])/.exec(index);
if (!lastImport || !list) {
  console.error(`Wrote ${file}.ts, but could not update index.ts; add ${className} to the list there by hand.`);
  process.exit(1);
}
const end = lastImport.index + lastImport[0].length;
writeFileSync(
  indexPath,
  (index.slice(0, end) + `\nimport { ${className} } from './${file}';` + index.slice(end)).replace(
    list[0],
    `${list[1]}${list[2].trim()}, ${className}${list[3]}`,
  ),
);
console.log(`Created packages/core/src/migrations/${file}.ts and added it to index.ts.`);
