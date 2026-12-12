import { useState } from 'react';
import { ActivityIndicator, Linking, Pressable, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { useNotify } from '@/lib/notify';
import { describeError, useApi } from '@/lib/session';
import { font, hairlineWidth, space, tabular, themed } from '@/lib/theme';
import { useLoad } from '@/lib/useLoad';

const useStyles = themed((t) => ({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: 5,
    paddingRight: space.md,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: t.surface,
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
  },
  pressed: { opacity: 0.7 },
  title: { ...font('semibold', 13, 16), color: t.text },
  number: { ...font('medium', 11, 14), ...tabular, color: t.textSecondary },
}));

/** "(415) 555-0100" from "+14155550100"; anything else as it is. */
function formatPhone(n: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(n);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : n;
}

/** The Messages app's bubble, white on its green tile, as in the web app's sidebar. */
function BubbleTile({ size = 30 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 36 36">
      <Defs>
        <LinearGradient id="ducat-messages" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#67f27d" />
          <Stop offset="1" stopColor="#12c33a" />
        </LinearGradient>
      </Defs>
      <Rect width="36" height="36" rx="18" fill="url(#ducat-messages)" />
      <Path
        transform="translate(5 5) scale(1.08)"
        fill="#fff"
        d="M12 3.6C17.2 3.6 21.2 6.9 21.2 11S17.2 18.4 12 18.4c-1.1 0-2.1-.15-3.05-.45-1.05.95-2.65 1.65-4.65 1.8.9-.8 1.5-1.8 1.75-2.9C4 15.5 2.8 13.4 2.8 11c0-4.1 4-7.4 9.2-7.4z"
      />
    </Svg>
  );
}

/**
 * Text Ducat, beside the home screen's title. With this phone linked it opens Messages on Ducat's number;
 * until then it starts a link and opens Messages with the code ready to send, which links it.
 * Nothing shows where the server has no texting set up.
 */
export function TextDucat() {
  const s = useStyles();
  const api = useApi();
  const { notify } = useNotify();
  const status = useLoad(() => api.messaging().catch(() => null), 0);
  const [busy, setBusy] = useState(false);

  const data = status.data;
  if (!data?.configured || !data.textTo) return null;
  const number = data.textTo;
  const linked = data.links.some((l) => l.status === 'linked');

  const open = async () => {
    if (linked) {
      await Linking.openURL(`sms:${number}`);
      return;
    }
    setBusy(true);
    try {
      const link = await api.startLink();
      await Linking.openURL(`sms:${link.textTo ?? number}&body=${encodeURIComponent(link.linkCode)}`);
      void status.refresh();
    } catch (err) {
      notify({
        tone: 'error',
        title: 'Could not start texting',
        body: describeError(err),
      });
    }
    setBusy(false);
  };

  return (
    <Pressable
      onPress={() => void open()}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={linked ? `Text Ducat at ${formatPhone(number)}` : 'Link this phone to text Ducat'}
      style={({ pressed }) => [s.pill, pressed && s.pressed]}
    >
      {busy ? (
        <View
          style={{
            width: 30,
            height: 30,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <ActivityIndicator />
        </View>
      ) : (
        <BubbleTile />
      )}
      <View>
        <Text style={s.title}>Text Ducat</Text>
        <Text style={s.number}>{linked ? formatPhone(number) : 'Link this phone'}</Text>
      </View>
    </Pressable>
  );
}
