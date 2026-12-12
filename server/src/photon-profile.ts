import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

/**
 * Sets the name and photo people see for Ducat in iMessage: the "New Contact Information: Ducat [Add]" banner
 * and the contact card. Run once per Photon project, after a change to the name or the logo:
 *
 *   pnpm --filter server photon:profile
 *
 * It reads SPECTRUM_PROJECT_ID and SPECTRUM_PROJECT_SECRET like the server does. The profile belongs to the
 * project, and Photon applies it to each dedicated iMessage line. Free and Pro projects ride a shared line,
 * which keeps Photon's own identity, so there the profile is stored but people do not see it yet.
 */

const API = 'https://spectrum.photon.codes';
const NAME = { firstName: 'Ducat', lastName: '' };
const AVATAR = join(dirname(fileURLToPath(import.meta.url)), '../assets/ducat-avatar.svg');

/** The logo as a square PNG, full bleed: iMessage crops contact photos to a circle. */
export function avatarPng(): Buffer {
  return Buffer.from(new Resvg(readFileSync(AVATAR, 'utf8'), { fitTo: { mode: 'width', value: 1024 } }).render().asPng());
}

export async function setPhotonProfile(config: { projectId: string; projectSecret: string }, log = console.log): Promise<void> {
  const auth = `Basic ${Buffer.from(`${config.projectId}:${config.projectSecret}`).toString('base64')}`;
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${API}/projects/${config.projectId}${path}`, {
      method,
      headers: { authorization: auth, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error(`${method} ${path}: Photon returned ${response.status}: ${(await response.text()).slice(0, 300)}`);
    return ((await response.json()) as { data: T }).data;
  };

  await call('PATCH', '/profile', NAME);
  log(`name set to "${`${NAME.firstName} ${NAME.lastName}`.trim()}"`);

  const { uploadUrl, key } = await call<{ uploadUrl: string; key: string }>('POST', '/profile/avatar/upload', { contentType: 'image/png' });
  const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: avatarPng() });
  if (!put.ok) throw new Error(`uploading the photo failed: ${put.status}: ${(await put.text()).slice(0, 300)}`);
  const { avatarUrl } = await call<{ avatarUrl: string }>('POST', '/profile/avatar/commit', { key });
  log(`photo set: ${avatarUrl}`);

  const { targetedLineCount } = await call<{ targetedLineCount: number }>('POST', '/profile/sync');
  const project = await call<{ name: string; profile: { imessageSynced: boolean } }>('GET', '/');
  log(
    targetedLineCount > 0
      ? `applying it to ${targetedLineCount} dedicated line${targetedLineCount === 1 ? '' : 's'} of "${project.name}"; synced so far: ${project.profile.imessageSynced}`
      : `"${project.name}" has no dedicated iMessage lines: the profile is saved, but a shared line does not show it`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const projectId = process.env.SPECTRUM_PROJECT_ID;
  const projectSecret = process.env.SPECTRUM_PROJECT_SECRET;
  if (!projectId || !projectSecret) {
    console.error('Set SPECTRUM_PROJECT_ID and SPECTRUM_PROJECT_SECRET.');
    process.exit(1);
  }
  setPhotonProfile({ projectId, projectSecret }).catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
}
