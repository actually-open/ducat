import { describe, expect, it } from 'vitest';
import { contentDisposition, r2Missing, r2Store, sniff } from '../src/storage';

const config = { accessKeyId: 'AKID', secretAccessKey: 'SECRET', bucket: 'ducat-files', accountId: 'acct123' };

describe('R2 storage', () => {
  it('says which settings are missing', () => {
    expect(r2Missing(config)).toEqual([]);
    expect(r2Missing({ accessKeyId: 'x' })).toEqual(['R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ACCOUNT_ID (or R2_ENDPOINT)']);
    expect(r2Missing({ ...config, accountId: undefined, endpoint: 'https://x.r2.cloudflarestorage.com' })).toEqual([]);
  });

  it('puts and deletes with signed requests to the account endpoint, each key part escaped', async () => {
    const sent: Request[] = [];
    const store = r2Store(config, (async (req: Request) => {
      sent.push(req);
      return new Response(null, { status: req.method === 'DELETE' ? 404 : 200 });
    }) as typeof fetch);
    await store.put('companies/c1/transactions/t1/f1/Blue%20Bottle.pdf', new Uint8Array([1, 2]), 'application/pdf');
    // a file already gone is not an error when deleting
    await store.delete('users/u1/avatar/f2');
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      'PUT https://acct123.r2.cloudflarestorage.com/ducat-files/companies/c1/transactions/t1/f1/Blue%2520Bottle.pdf',
      'DELETE https://acct123.r2.cloudflarestorage.com/ducat-files/users/u1/avatar/f2',
    ]);
    expect(sent[0]!.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/auto\/s3\/aws4_request/);
    expect(sent[0]!.headers.get('content-type')).toBe('application/pdf');
  });

  it('refuses quietly to pretend an upload worked', async () => {
    const store = r2Store(config, (async () => new Response('AccessDenied', { status: 403 })) as unknown as typeof fetch);
    await expect(store.put('k', new Uint8Array([1]), 'image/png')).rejects.toThrow('R2 upload failed (403)');
  });

  it('signs a short-lived link that names the file and its type', async () => {
    const store = r2Store(config);
    const url = new URL(await store.signedUrl('users/u1/avatar/f1', { contentType: 'image/png', inline: true, expiresIn: 600 }));
    expect(url.origin + url.pathname).toBe('https://acct123.r2.cloudflarestorage.com/ducat-files/users/u1/avatar/f1');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('600');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get('response-content-type')).toBe('image/png');
    expect(url.searchParams.get('response-content-disposition')).toBe('inline');
    const saved = new URL(await store.signedUrl('k', { contentType: 'text/csv', filename: 'Café.csv', inline: false }));
    expect(saved.searchParams.get('response-content-disposition')).toBe(`attachment; filename="Caf_.csv"; filename*=UTF-8''Caf%C3%A9.csv`);
  });

  it('knows a file by its first bytes', () => {
    expect(sniff(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBe('image/png');
    expect(sniff(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniff(new TextEncoder().encode('%PDF-1.4'))).toBe('application/pdf');
    expect(sniff(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull();
    expect(contentDisposition(true)).toBe('inline');
  });
});
