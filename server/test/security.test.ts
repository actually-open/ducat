import * as core from '@florin/core';
import { describe, expect, it } from 'vitest';
import { isPublicAddress, sniffImage } from '../src/favicon';
import { agentCtx, ownerActionTools } from '../src/model';
import { splitLinks } from '../src/photon';
import { vouchesForEmail } from '../src/social';

/** The server half of the fixes from the security review of December 2026. */

const ctx = (scopes: core.Scope[], role: core.Role = 'owner'): core.Ctx => ({
  db: null as unknown as core.Db,
  companyId: 'c',
  actor: { kind: 'agent', id: 't', label: 'Key (for Ada)', channel: 'api' },
  userId: 'u',
  role,
  scopes: new Set(scopes),
});

describe('the assistant', () => {
  it('never gets more than the key that asked it', () => {
    expect([...agentCtx(ctx(['ledger:read'])).scopes]).toEqual(['ledger:read']);
    expect([...agentCtx(ctx(['ledger:read', 'ledger:post'])).scopes]).toEqual(['ledger:read', 'ledger:propose']);
  });

  it('gets posting tools only for an instruction, not a question about how something is categorized', () => {
    const owner = { ...ctx([...core.ALL_SCOPES]), actor: { kind: 'user' as const, id: 'u', label: 'Ada', channel: 'web' as const } };
    expect(ownerActionTools(owner, 'How is AWS categorized?')).toHaveLength(0);
    expect(ownerActionTools(owner, 'Categorize them all as software.').length).toBeGreaterThan(0);
  });
});

describe('a link in a text', () => {
  it('is sent as a preview only when it is on our own site', () => {
    const ours = 'https://books.ducat.tax/l/abcdefghijklmnopqrstuv';
    const theirs = 'https://evil.example/l/abcdefghijklmnopqrstuv';
    expect(splitLinks(`See ${ours}`, 'https://books.ducat.tax').links).toEqual([ours]);
    const split = splitLinks(`See ${theirs}`, 'https://books.ducat.tax');
    expect(split.links).toEqual([]);
    expect(split.text).toContain(theirs);
  });
});

describe('Google vouching for an email', () => {
  it('counts for Gmail and Workspace, not for any other domain', () => {
    expect(vouchesForEmail('google', { email: 'ada@gmail.com', email_verified: true })).toBe(true);
    expect(vouchesForEmail('google', { email: 'ada@corp.com', email_verified: true, hd: 'corp.com' })).toBe(true);
    expect(vouchesForEmail('google', { email: 'ada@corp.com', email_verified: true })).toBe(false);
    expect(vouchesForEmail('google', { email: 'ada@gmail.com', email_verified: false })).toBe(false);
    expect(vouchesForEmail('apple', { email: 'ada@corp.com', email_verified: 'true' })).toBe(true);
  });
});

describe('an icon from someone else’s site', () => {
  const svg = (inner: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`);

  it('refuses an SVG that hides script behind a prefix or an encoded character', () => {
    expect(sniffImage(svg('<circle r="4"/>'))).toBe('image/svg+xml');
    expect(sniffImage(svg('<x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script>'))).toBeNull();
    expect(sniffImage(svg('<a href="&#106;avascript:alert(1)"><circle r="4"/></a>'))).toBeNull();
  });

  it('never reaches an IPv4 address carried inside IPv6', () => {
    for (const address of ['::10.0.0.1', '2002:a00:1::', '2001:0:a00:1::', 'fec0::1']) expect(isPublicAddress(address)).toBe(false);
    expect(isPublicAddress('2606:4700::1111')).toBe(true);
  });
});
