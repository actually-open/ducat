import type { MigrationInterface } from 'typeorm';
import { Init1796688000000 } from './1796688000000-Init';
import { AddSocialSignIn1796708961607 } from './1796708961607-AddSocialSignIn';
import { AddPasskeys1796873000000 } from './1796873000000-AddPasskeys';
import { AddWallets1796900000000 } from './1796900000000-AddWallets';
import { AddCharts1797000000000 } from './1797000000000-AddCharts';
import { AddMeowTreasuryRamp1797100000000 } from './1797100000000-AddMeowTreasuryRamp';
import { AddHistorySynced1797200000000 } from './1797200000000-AddHistorySynced';
import { AddPageLinks1797300000000 } from './1797300000000-AddPageLinks';
import { AddViews1797400000000 } from './1797400000000-AddViews';
import { AddFixRuns1797600000000 } from './1797600000000-AddFixRuns';
import { ClosingTheBooks1797700000000 } from './1797700000000-ClosingTheBooks';
import { OneMaskInNames1797800000000 } from './1797800000000-OneMaskInNames';
import { AddLookupIndexes1797900000000 } from './1797900000000-AddLookupIndexes';
import { OrderMessages1797950000000 } from './1797950000000-OrderMessages';
import { AddEmailVerification1798000000000 } from './1798000000000-AddEmailVerification';
import { AddCompanyModelKey1798100000000 } from './1798100000000-AddCompanyModelKey';
import { AiIntegrations1798200000000 } from './1798200000000-AiIntegrations';
import { AddTelegram1798300000000 } from './1798300000000-AddTelegram';
import { AddFiles1798400000000 } from './1798400000000-AddFiles';
import { SealFiles1798500000000 } from './1798500000000-SealFiles';
import { EraseCompany1798600000000 } from './1798600000000-EraseCompany';
import { AddAuthenticatorApps1798700000000 } from './1798700000000-AddAuthenticatorApps';
import { AddAmortization1798800000000 } from './1798800000000-AddAmortization';
import { AddUnamortizeProposals1798900000000 } from './1798900000000-AddUnamortizeProposals';
import { ReconciliationsAndClasses1799000000000 } from './1799000000000-ReconciliationsAndClasses';
import { AddSessionConfirmation1799100000000 } from './1799100000000-AddSessionConfirmation';
import { AddEncryptionKeys1799200000000 } from './1799200000000-AddEncryptionKeys';
import { AddPasswordResets1799300000000 } from './1799300000000-AddPasswordResets';
import { AddShortLinks1799400000000 } from './1799400000000-AddShortLinks';
import { AddVendorSites1799500000000 } from './1799500000000-AddVendorSites';
import { MergeContacts1799900000000 } from './1799900000000-MergeContacts';
import { AddShopifyWhop1799600000000 } from './1799600000000-AddShopifyWhop';
import { CategorizedAt1799700000000 } from './1799700000000-CategorizedAt';
import { HealCheckedAt1799800000000 } from './1799800000000-HealCheckedAt';
import { MessageTurns1800000000000 } from './1800000000000-MessageTurns';
import { RevokeOrphanedLinks1800100000000 } from './1800100000000-RevokeOrphanedLinks';
import { AddVendorLogos1800200000000 } from './1800200000000-AddVendorLogos';
import { AddSupportAccess1800300000000 } from './1800300000000-AddSupportAccess';
import { QuickBooksImport1800400000000 } from './1800400000000-QuickBooksImport';
import { HealSweepIndexes1800500000000 } from './1800500000000-HealSweepIndexes';
import { AddPlans1800600000000 } from './1800600000000-AddPlans';
import { SyncAttempts1800700000000 } from './1800700000000-SyncAttempts';
import { QuickBooksPlans1800800000000 } from './1800800000000-QuickBooksPlans';
import { BookVersions1800900000000 } from './1800900000000-BookVersions';
import { WalletHoldings1801000000000 } from './1801000000000-WalletHoldings';
import { AddCoinbaseSlashRho1801100000000 } from './1801100000000-AddCoinbaseSlashRho';
import { MigrationRequests1801200000000 } from './1801200000000-MigrationRequests';
import { CryptoLedger1801300000000 } from './1801300000000-CryptoLedger';
import { CryptoCategory1801400000000 } from './1801400000000-CryptoCategory';
import { AddTaxes1801500000000 } from './1801500000000-AddTaxes';
import { AddSchedules1801600000000 } from './1801600000000-AddSchedules';

/**
 * Every migration, oldest first. The list is explicit so nothing depends on
 * scanning the disk; `pnpm migrate:create Name` adds the new class here.
 */
export const migrations: (new () => MigrationInterface)[] = [
  Init1796688000000,
  AddSocialSignIn1796708961607,
  AddPasskeys1796873000000,
  AddWallets1796900000000,
  AddCharts1797000000000,
  AddMeowTreasuryRamp1797100000000,
  AddHistorySynced1797200000000,
  AddPageLinks1797300000000,
  AddViews1797400000000,
  AddFixRuns1797600000000,
  ClosingTheBooks1797700000000,
  OneMaskInNames1797800000000,
  AddLookupIndexes1797900000000,
  OrderMessages1797950000000,
  AddEmailVerification1798000000000,
  AddCompanyModelKey1798100000000,
  AiIntegrations1798200000000,
  AddTelegram1798300000000,
  AddFiles1798400000000,
  SealFiles1798500000000,
  EraseCompany1798600000000,
  AddAuthenticatorApps1798700000000,
  AddAmortization1798800000000,
  AddUnamortizeProposals1798900000000,
  ReconciliationsAndClasses1799000000000,
  AddSessionConfirmation1799100000000,
  AddEncryptionKeys1799200000000,
  AddPasswordResets1799300000000,
  AddShortLinks1799400000000,
  AddVendorSites1799500000000,
  AddShopifyWhop1799600000000,
  CategorizedAt1799700000000,
  HealCheckedAt1799800000000,
  MergeContacts1799900000000,
  MessageTurns1800000000000,
  RevokeOrphanedLinks1800100000000,
  AddVendorLogos1800200000000,
  AddSupportAccess1800300000000,
  QuickBooksImport1800400000000,
  HealSweepIndexes1800500000000,
  AddPlans1800600000000,
  SyncAttempts1800700000000,
  QuickBooksPlans1800800000000,
  BookVersions1800900000000,
  WalletHoldings1801000000000,
  AddCoinbaseSlashRho1801100000000,
  MigrationRequests1801200000000,
  CryptoLedger1801300000000,
  CryptoCategory1801400000000,
  AddTaxes1801500000000,
  AddSchedules1801600000000,
];
