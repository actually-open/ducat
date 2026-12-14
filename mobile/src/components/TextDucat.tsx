import type { LinkSettings, MessagingLink } from '@florin/shared';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Linking, Platform, Pressable, Switch, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { useNotify } from '@/lib/notify';
import { describeError, useApi } from '@/lib/session';
import { font, hairlineWidth, space, tabular, themed, type } from '@/lib/theme';
import { useLoad } from '@/lib/useLoad';
import { Card, Hairline, Row, SectionLabel, Segmented } from './ui';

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
  preference: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm },
  label: { ...type.bodyMedium, color: t.text },
  hint: { ...type.captionRegular, color: t.textSecondary },
  saving: { opacity: 0.6 },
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

/** Returning from Messages can mean the phone just linked, or a preference changed by text. */
export function useMessageLinks() {
  const api = useApi();
  const status = useLoad(() => api.messaging(), api);
  const { refresh } = status;
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => listener.remove();
  }, [refresh]);
  const phones = status.data?.configured ? status.data.links.filter((link) => link.provider === 'photon' && link.status === 'linked') : [];
  return { ...status, phones };
}

/** Only patch the changed field. Texts can update other settings while this screen is open. */
export function TextPreferences({ link, onSaved }: { link: MessagingLink; onSaved: (updated: MessagingLink) => void }) {
  const s = useStyles();
  const api = useApi();
  const { notify } = useNotify();
  const [pending, setPending] = useState<LinkSettings | null>(null);
  const settings = { ...link.settings, ...pending };
  const zone = settings.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const update = async (change: LinkSettings) => {
    if (pending) return;
    setPending(change);
    try {
      onSaved(await api.updateLink(link.id, { ...change, ...(!settings.timeZone ? { timeZone: zone } : {}) }));
    } catch (err) {
      notify({ tone: 'error', title: 'Could not save iMessage settings', body: describeError(err) });
    } finally {
      setPending(null);
    }
  };

  return (
    <View>
      <SectionLabel>{link.handle ? `iMessage · ${formatPhone(link.handle)}` : 'iMessage'}</SectionLabel>
      <Card>
        <View pointerEvents={pending ? 'none' : 'auto'} style={pending && s.saving} accessibilityState={{ busy: !!pending }}>
          <View style={s.preference}>
            <Text style={s.label}>Reply length</Text>
            <Segmented<NonNullable<LinkSettings['replyLength']>>
              options={[
                { value: 'brief', label: 'Brief' },
                { value: 'standard', label: 'Normal' },
                { value: 'detailed', label: 'Detailed' },
              ]}
              value={settings.replyLength ?? 'standard'}
              onChange={(replyLength) => void update({ replyLength })}
            />
          </View>
          <Hairline inset={space.lg} />
          <View style={s.preference}>
            <Text style={s.label}>Cash recaps</Text>
            <Segmented<NonNullable<LinkSettings['recap']>>
              options={[
                { value: 'off', label: 'Off' },
                { value: 'daily', label: 'Daily' },
                { value: 'weekly', label: 'Fridays' },
              ]}
              value={settings.recap ?? 'off'}
              onChange={(recap) => void update({ recap })}
            />
            <Text style={s.hint}>Money in, money out and what changed. Sent after 9 am ({zone.split('/').pop()?.replace(/_/g, ' ')} time).</Text>
          </View>
          <Hairline inset={space.lg} />
          <Row
            title="Spending insights"
            subtitle="Flag possible duplicates and jumps in spending."
            right={
              <Switch
                accessibilityLabel="Spending insights"
                value={!!settings.insights}
                onValueChange={(insights) => void update({ insights })}
              />
            }
          />
          <Hairline inset={space.lg} />
          <Row
            title="Pause alerts"
            subtitle="You can still ask questions."
            right={
              <Switch
                accessibilityLabel="Pause iMessage alerts"
                value={!!settings.paused}
                onValueChange={(paused) => void update({ paused })}
              />
            }
          />
        </View>
      </Card>
    </View>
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
  const status = useMessageLinks();
  const [busy, setBusy] = useState(false);

  const data = status.data;
  if (!data?.configured || (!data.textTo && Platform.OS !== 'ios')) return null;
  const number = data.textTo;
  const linked = !!number && status.phones.length > 0;

  const open = async (handle?: string) => {
    setBusy(true);
    try {
      if (linked) {
        await Linking.openURL(`sms:${number}`);
      } else {
        const link = await api.startLink(handle);
        const destination = link.textTo ?? number;
        if (!destination) throw new Error('Ducat could not get an iMessage number for this phone. Check the country code and try again.');
        await Linking.openURL(`sms:${destination}&body=${encodeURIComponent(link.linkCode)}`);
      }
    } catch (err) {
      notify({
        tone: 'error',
        title: 'Could not start texting',
        body: describeError(err),
      });
    }
    setBusy(false);
  };

  // Photon needs a sender number to assign a destination on a shared line.
  const start = () => {
    if (number) return void open();
    Alert.prompt(
      'Link this phone',
      'Enter your iMessage number with its country code. Messages will open with a link code for you to send.',
      (value) => {
        const phone = value.replace(/[\s().-]/g, '');
        if (!/^\+[1-9]\d{6,14}$/.test(phone)) {
          notify({ tone: 'error', title: 'Include the country code', body: 'For example, +1 415 555 0100.' });
          return;
        }
        void open(phone);
      },
      'plain-text',
      '+',
      'phone-pad',
    );
  };

  return (
    <Pressable
      onPress={start}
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
