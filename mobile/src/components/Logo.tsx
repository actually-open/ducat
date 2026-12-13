import type { MerchantLogo } from '@florin/shared';
import { useState } from 'react';
import { Image, type ImageSourcePropType, Text, View } from 'react-native';

import { useSession } from '@/lib/session';
import { font, hairlineWidth, useTheme } from '@/lib/theme';

/** The same as the web's LOGO_VERSION: raised when the logos kept on the server change, so a cached miss is asked again. */
const LOGO_VERSION = 3;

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
  /** What the server knows: a logo the bank sent, or a website to take the icon from. */
  logo?: MerchantLogo | null;
  /** A logo kept in the app, shown before anything from the server. */
  local?: ImageSourcePropType;
  size?: number;
  /** Let the logo fill the whole tile, as account icons do, instead of sitting inside it with a margin. */
  fill?: boolean;
}

/**
 * Whoever a transaction was with, or the bank an account is at: their logo on a white tile (most are drawn for a
 * light page), or their initials when there is none or it will not load.
 */
export function Logo({ name, logo, local, size = 36, fill = false }: LogoProps) {
  const t = useTheme();
  const { company, serverImage } = useSession();
  const [failed, setFailed] = useState<string | null>(null);

  const remote = logo?.url
    ? { uri: logo.url }
    : logo?.domain && company
      ? serverImage(`/c/${company.id}/logos/${encodeURIComponent(logo.domain)}?v=${LOGO_VERSION}`)
      : null;
  const source = local ?? remote;
  const key = local ? 'local' : (remote?.uri ?? null);
  // an account's logo is a circle; a vendor's is a rounded square
  const radius = fill ? size / 2 : Math.round(size * 0.28);
  const tile = { width: size, height: size, borderRadius: radius, borderCurve: 'continuous' as const, alignItems: 'center' as const, justifyContent: 'center' as const, overflow: 'hidden' as const };

  if (source && failed !== key) {
    const inner = fill ? size : Math.round(size * 0.72);
    return (
      <View style={[tile, { backgroundColor: '#FFFFFF', borderWidth: hairlineWidth, borderColor: t.hairline }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Image source={source} style={{ width: inner, height: inner }} resizeMode={fill ? 'cover' : 'contain'} onError={() => setFailed(key)} />
      </View>
    );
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
