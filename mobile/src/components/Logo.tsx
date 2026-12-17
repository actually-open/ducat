import { type MerchantLogo, type SourceTransaction, transactionTitle } from '@florin/shared';
import { useState } from 'react';
import { Image, type ImageSourcePropType, Text, View } from 'react-native';

import { chainLogo, chainLogos } from '@/lib/providerLogos';
import { useSession } from '@/lib/session';
import { font, useTheme } from '@/lib/theme';

/**
 * Raised when the logos kept on the server change, so a cached miss is asked again. Ahead of the web's: 4 is
 * when the app began asking for PNGs, which a cached SVG or .ico from before would not be.
 */
const LOGO_VERSION = 6;

/** Initials and a colour of their own for a name, the same on every screen. */
function initialsOf(name: string): { letters: string; hue: number } {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  const letters = ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '?';
  let hash = 0;
  for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return { letters, hue: hash % 360 };
}

interface LogoProps {
  name: string;
  /** A company upload, a logo the bank sent, or a website to take the icon from. */
  logo?: MerchantLogo | null;
  /** A logo kept in the app, shown before anything from the server. */
  local?: ImageSourcePropType;
  size?: number;
}

/**
 * A picture cut to a circle, with a thin line over its edge. The line is drawn on the picture rather than around
 * it, so no background shows between the two: `white` is only for a logo that may have nothing behind it.
 */
export function LogoCircle({ source, size, white = false, onError }: { source: ImageSourcePropType; size: number; white?: boolean; onError?: () => void }) {
  const t = useTheme();
  const circle = { width: size, height: size, borderRadius: size / 2 };
  return (
    <View style={circle} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Image source={source} style={[circle, white ? { backgroundColor: '#FFFFFF' } : null]} resizeMode="cover" onError={onError} />
      <View
        pointerEvents="none"
        style={[circle, { position: 'absolute', top: 0, left: 0, borderWidth: 1, borderColor: t.dark ? 'rgba(240, 238, 229, 0.16)' : 'rgba(30, 30, 27, 0.12)' }]}
      />
    </View>
  );
}

/**
 * Whoever a transaction was with, or the bank an account is at: their logo filling a white circle (most are drawn for a
 * light page), or their initials when there is none or it will not load.
 */
export function Logo({ name, logo, local, size = 36 }: LogoProps) {
  const t = useTheme();
  const { company, imageSource, serverImage } = useSession();
  const [failed, setFailed] = useState<string[]>([]);

  // in order: the logo kept in the app, the one the bank sent, the website's icon (as a PNG: React Native draws
  // neither SVG nor .ico); a source that will not load gives way to the next, and initials come last
  const sources: { key: string; source: ImageSourcePropType }[] = [];
  if (local) sources.push({ key: 'local', source: local });
  if (logo?.url) sources.push({ key: logo.url, source: logo.url.startsWith('/api/') ? imageSource(logo.url) : { uri: logo.url } });
  if (logo?.domain && company) {
    const site = serverImage(`/c/${company.id}/logos/${encodeURIComponent(logo.domain)}?format=png&v=${LOGO_VERSION}`);
    if (site?.uri) sources.push({ key: site.uri, source: site });
  }
  const next = sources.find((s) => !failed.includes(s.key));
  // every logo is a circle it fills, a vendor's as much as an account's, as on the web
  const radius = size / 2;
  const tile = { width: size, height: size, borderRadius: radius, borderCurve: 'continuous' as const, alignItems: 'center' as const, justifyContent: 'center' as const, overflow: 'hidden' as const };

  if (next) {
    return <LogoCircle key={next.key} source={next.source} size={size} white={next.key !== 'local'} onError={() => setFailed((f) => [...f, next.key])} />;
  }

  const { letters, hue } = initialsOf(name);
  return (
    <View
      style={[tile, { backgroundColor: t.dark ? `hsl(${hue}, 22%, 22%)` : `hsl(${hue}, 42%, 92%)` }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text style={[font('semibold', Math.round(size * 0.36), Math.round(size * 0.44)), { color: t.dark ? `hsl(${hue}, 45%, 80%)` : `hsl(${hue}, 38%, 30%)` }]}>{letters}</Text>
    </View>
  );
}

/** Whoever a transaction was with, or the blockchain it was on: two of them, one over the other, when it crossed. */
export function TransactionLogo({ txn, size }: { txn: SourceTransaction; size: number }) {
  const t = useTheme();
  const marks = chainLogos(txn).slice(0, 2);
  if (marks.length < 2) return <Logo name={transactionTitle(txn)} logo={txn.logo} local={chainLogo(txn)} size={size} />;
  // together as wide as one logo, so the names beside them stay in line
  const each = Math.round(size * 0.66);
  return (
    <View style={{ width: size, height: size, justifyContent: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {marks.map((source, i) => (
        <View key={i} style={{ position: 'absolute', left: i ? size - each : 0, borderRadius: each, backgroundColor: t.surface, padding: i ? 1.5 : 0, margin: i ? -1.5 : 0 }}>
          <LogoCircle source={source} size={each} />
        </View>
      ))}
    </View>
  );
}
