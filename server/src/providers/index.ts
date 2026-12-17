import * as core from '@florin/core';
import type { Router } from 'express';
import type { Deps } from '../http';
import { BREX_PERMISSIONS, brexProvider } from './brex';
import { coinbaseProvider } from './coinbase';
import { meowProvider } from './meow';
import { mercuryProvider } from './mercury';
import { createHostedLink, createLinkToken, hostedLinkResult, plaidConfig, plaidProvider } from './plaid';
import { rampProvider } from './ramp';
import { RHO_PERMISSIONS, rhoProvider } from './rho';
import { slashProvider } from './slash';
import { stripeProvider } from './stripe';
import { shopifyProvider } from './shopify';
import { stripeTreasuryProvider } from './stripe-treasury';
import { chainReadiness, WALLET_CHAINS, walletProvider } from './wallet';
import { whopProvider } from './whop';
import { providerWebhooks as webhookRouter } from './webhooks';

/**
 * Bank and payment adapters. Each one implements core's Provider interface;
 * this file registers them, describes how each is connected, and receives the
 * webhooks that make a sync happen right away.
 */

export interface ProviderInfo {
  id: core.ProviderId;
  name: string;
  description: string;
  flow: 'instant' | 'credentials' | 'plaid_link';
  /** optional: may be left empty; every other field must be filled in. */
  fields: { key: string; label: string; secret: boolean; placeholder?: string; help?: string; optional?: boolean; multiline?: boolean }[];
  available: boolean;
  note?: string;
  /** For wallets: the chains, each shown as a choice of its own. */
  networks?: { id: string; name: string; available: boolean; note?: string }[];
  /** For an API key: the addresses Ducat calls from, for a provider that lets a key be limited to some. */
  allowIps?: string[];
  /** What the key must be allowed to do, as the provider names each; a key without all of them is refused. */
  permissions?: { scope: string; label: string }[];
}

/** Where Ducat's servers call out from; OUTBOUND_IPS (comma-separated) overrides it. */
const OUTBOUND_IPS = (process.env.OUTBOUND_IPS ?? '74.220.48.0/24,74.220.56.0/24')
  .split(',')
  .map((ip) => ip.trim())
  .filter(Boolean);
/** Providers connected with an API key, which may be limited to the addresses that use it. */
const KEYED = new Set<string>(['mercury', 'meow', 'stripe_treasury', 'brex', 'ramp', 'stripe', 'coinbase', 'slash', 'rho']);

const INFO: Omit<ProviderInfo, 'available'>[] = [
  {
    id: 'mercury',
    name: 'Mercury',
    description: 'Checking, savings and treasury accounts.',
    flow: 'credentials',
    fields: [
      {
        key: 'apiToken',
        label: 'API token',
        secret: true,
        help: 'In Mercury: Settings, then API Tokens. A read-only token is enough.',
      },
    ],
  },
  {
    id: 'meow',
    name: 'Meow',
    description: 'Business checking and treasury accounts.',
    flow: 'credentials',
    fields: [
      {
        key: 'apiKey',
        label: 'API key',
        secret: true,
        help: 'Create one in the Meow dashboard with the accounts:read, accounts:balances and accounts:transactions scopes.',
      },
    ],
  },
  {
    id: 'slash',
    name: 'Slash',
    description: 'Business checking, charge cards and Global USD.',
    flow: 'credentials',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, help: 'In Slash: Settings, then API keys. Create it as Read-only.' },
      {
        key: 'legalEntity',
        label: 'Legal entity ID (optional)',
        secret: false,
        optional: true,
        placeholder: 'le_...',
        help: 'Only if your Slash login covers more than one company.',
      },
    ],
  },
  {
    id: 'rho',
    name: 'Rho',
    description: 'Checking, savings, treasury and corporate cards.',
    flow: 'credentials',
    fields: [
      {
        key: 'apiToken',
        label: 'Access token',
        secret: true,
        placeholder: 'rhobat_...',
        help: 'In Rho: Settings, then API, then Access Tokens. Give it only read scopes.',
      },
    ],
    permissions: RHO_PERMISSIONS.map((p) => ({ scope: p.scope, label: p.label })),
  },
  {
    id: 'stripe_treasury',
    name: 'Stripe Treasury',
    description: 'Financial accounts held at Stripe, with their own account numbers.',
    flow: 'credentials',
    fields: [
      {
        key: 'apiKey',
        label: 'Restricted API key',
        secret: true,
        placeholder: 'rk_live_...',
        help: 'Create a restricted key with read access to Treasury financial accounts and Treasury transactions.',
      },
      {
        key: 'account',
        label: 'Connected account ID (optional)',
        secret: false,
        optional: true,
        placeholder: 'acct_...',
        help: 'Only when the financial accounts belong to a connected account of your platform.',
      },
    ],
  },
  {
    id: 'brex',
    name: 'Brex',
    description: 'Cards and cash accounts.',
    flow: 'credentials',
    fields: [
      {
        key: 'apiToken',
        label: 'User token',
        secret: true,
        help: 'In Brex: Developer, then Settings. Grant read access to accounts and transactions.',
      },
    ],
    permissions: BREX_PERMISSIONS.map((p) => ({ scope: p.scope, label: p.label })),
  },
  {
    id: 'ramp',
    name: 'Ramp',
    description: 'Corporate cards, payments to Ramp and cash back.',
    flow: 'credentials',
    fields: [
      {
        key: 'clientId',
        label: 'Client ID',
        secret: false,
        help: 'In Ramp: Company, then Developer, then Create new app. Add the Client Credentials grant with the transactions:read, business:read, transfers:read and cashbacks:read scopes.',
      },
      { key: 'clientSecret', label: 'Client secret', secret: true },
    ],
  },
  {
    id: 'stripe',
    name: 'Stripe',
    description: 'Charges, fees, refunds and payouts from your Stripe balance.',
    flow: 'credentials',
    fields: [
      {
        key: 'apiKey',
        label: 'Restricted API key',
        secret: true,
        placeholder: 'rk_live_...',
        help: 'Create a restricted key with read access to Balance and Balance transactions.',
      },
    ],
  },
  {
    id: 'shopify',
    name: 'Shopify',
    description: 'Orders, fees, refunds, chargebacks and payouts from your Shopify Payments balance.',
    flow: 'credentials',
    fields: [
      { key: 'shop', label: 'Store address', secret: false, placeholder: 'acme.myshopify.com' },
      { key: 'clientId', label: 'Client ID', secret: false },
      { key: 'clientSecret', label: 'Client secret', secret: true },
    ],
  },
  {
    id: 'whop',
    name: 'Whop',
    description: 'Sales, Whop fees, refunds, disputes and withdrawals from your Whop balance.',
    flow: 'credentials',
    fields: [
      { key: 'apiKey', label: 'Company API key', secret: true },
      {
        key: 'accountId',
        label: 'Company ID (optional)',
        secret: false,
        optional: true,
        placeholder: 'biz_...',
        help: 'Only if Ducat cannot tell which company the key belongs to.',
      },
    ],
  },
  {
    id: 'coinbase',
    name: 'Coinbase Business',
    description: 'Cash and crypto held at Coinbase, with deposits, payments and trades.',
    flow: 'credentials',
    fields: [
      { key: 'keyName', label: 'API key name', secret: false, placeholder: 'organizations/…/apiKeys/…' },
      {
        key: 'privateKey',
        label: 'Private key',
        secret: true,
        placeholder: '-----BEGIN EC PRIVATE KEY-----',
        help: 'In the Coinbase Developer Platform: API keys, then Secret API keys. Choose ECDSA and only the View permission.',
      },
    ],
  },
  {
    id: 'plaid',
    name: 'Other banks',
    description: 'Thousands of banks and cards through Plaid.',
    flow: 'plaid_link',
    fields: [],
  },
  {
    id: 'wallet',
    name: 'Crypto wallet',
    description: 'A wallet address on Ethereum, Base, Arbitrum, Polygon, BNB Chain, Optimism, Hyperliquid, Avalanche, Tempo or Solana, or a portfolio of them, read from its public address.',
    flow: 'credentials',
    fields: [
      { key: 'network', label: 'Network', secret: false },
      { key: 'address', label: 'Wallet address', secret: false, placeholder: '0x… or a Solana address', help: 'Only the public address. Ducat never asks for a seed phrase or private key.' },
    ],
  },
  {
    id: 'demo',
    name: 'Sample data',
    description: 'Three months of made-up bank and card transactions, for trying Ducat out. Not for books you will keep.',
    flow: 'instant',
    fields: [],
  },
];

export function providerInfo(): ProviderInfo[] {
  const registered = new Set(core.availableProviders());
  return INFO.map((info) => {
    if (info.id === 'wallet') {
      const networks = WALLET_CHAINS.map((c) => ({ id: c.id, name: c.name, ...chainReadiness(c) }));
      const any = networks.some((n) => n.available);
      return { ...info, networks, available: any, ...(any ? {} : { note: 'Needs AWAKEN_CLIENT_ID and AWAKEN_SECRET_KEY on the server.' }) };
    }
    return {
      ...info,
      available: registered.has(info.id),
      ...(registered.has(info.id) ? {} : { note: 'Not set up on this server.' }),
      ...(KEYED.has(info.id) && OUTBOUND_IPS.length ? { allowIps: OUTBOUND_IPS } : {}),
    };
  });
}

/**
 * Register the adapters whose requirements are met. Mercury, Meow, Brex, Ramp,
 * Stripe, Stripe Treasury, Shopify, Whop, Coinbase, Slash and Rho need nothing from the server (each connection
 * brings its own key); Plaid
 * needs PLAID_CLIENT_ID and PLAID_SECRET.
 */
export function registerProviders(): void {
  core.registerProvider(mercuryProvider);
  core.registerProvider(meowProvider);
  core.registerProvider(stripeTreasuryProvider);
  core.registerProvider(brexProvider);
  core.registerProvider(rampProvider);
  core.registerProvider(stripeProvider);
  core.registerProvider(shopifyProvider);
  core.registerProvider(whopProvider);
  core.registerProvider(coinbaseProvider);
  core.registerProvider(slashProvider);
  core.registerProvider(rhoProvider);
  // always there: it says for itself whether Awaken's keys are set
  core.registerProvider(walletProvider);
  if (plaidConfig()) core.registerProvider(plaidProvider);
}

/** Plaid Link hosted by Plaid, for the phone app: the address to open, and the token to ask about afterwards. */
export async function plaidHostedLink(userId: string, completionRedirect: string, accessToken?: string): Promise<{ linkToken: string; url: string }> {
  if (!plaidConfig()) return core.fail('validation', 'Plaid is not set up on this server.');
  return createHostedLink(userId, completionRedirect, accessToken);
}

/** The public token a hosted Link session produced, or null when the person left without adding a bank. */
export async function plaidHostedResult(linkToken: string): Promise<{ publicToken: string | null; finished: boolean }> {
  if (!plaidConfig()) return core.fail('validation', 'Plaid is not set up on this server.');
  return hostedLinkResult(linkToken);
}

/** A token that opens Plaid Link in the browser for this person. */
export async function plaidLinkToken(userId: string, accessToken?: string): Promise<string> {
  if (!plaidConfig()) return core.fail('validation', 'Plaid is not set up on this server.');
  return createLinkToken(userId, accessToken);
}

/**
 * Webhooks that tell us a provider has new data, so a sync runs right away:
 * POST /webhooks/stripe, /webhooks/plaid and /webhooks/mercury (see webhooks.ts).
 */
export function providerWebhooks(deps: Deps): Router {
  return webhookRouter(deps);
}
