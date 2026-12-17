import type { Connection, ProviderInfo } from '@florin/shared';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View, useWindowDimensions, type PressableInstance } from 'react-native';

import { fetchQuery } from '@/lib/cache';
import { useLive } from '@/lib/live';
import { useNotify } from '@/lib/notify';
import { queries } from '@/lib/queries';
import { describeError, useApi } from '@/lib/session';
import { hairlineWidth, radius, space, themed, touch, type, useTheme } from '@/lib/theme';

import { Field } from './Field';
import { MoreIcon } from './icons';
import { Button, Hairline } from './ui';

const MENU = 232;

const useStyles = themed((t) => ({
  trigger: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  pressed: { backgroundColor: t.pressed },
  menu: {
    position: 'absolute',
    width: MENU,
    backgroundColor: t.surface,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    paddingVertical: space.xs,
    shadowColor: '#000',
    shadowOpacity: t.dark ? 0.5 : 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  item: { minHeight: touch, justifyContent: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm },
  itemLabel: { ...type.body, color: t.text },
  itemNote: { ...type.captionRegular, color: t.textSecondary },
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  dim: { backgroundColor: t.overlay },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  dialog: {
    width: '100%',
    maxWidth: 400,
    maxHeight: '85%',
    backgroundColor: t.bg,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    overflow: 'hidden',
  },
  form: { padding: space.xl, gap: space.lg },
  title: { ...type.title, color: t.text },
  body: { ...type.body, color: t.textSecondary },
  error: { ...type.small, color: t.negative },
  buttons: { flexDirection: 'row', gap: space.md },
}));

type Step = 'menu' | 'rename' | 'accounts' | 'disconnect';

interface ConnectionMenuProps {
  connection: Connection;
  name: string;
  /** What connecting it takes, for reconnecting; missing when the server no longer offers it. */
  provider: ProviderInfo | undefined;
  /** Says it is syncing, where the screen shows when it last did. */
  syncing: boolean;
  onSyncing: (on: boolean) => void;
}

/**
 * The three dots beside a bank, card or wallet, and what they open: the same things the web's Accounts page does.
 * The dialogs take the menu's place inside one modal, since iOS will not open a second while the first is closing.
 */
export function ConnectionMenu({ connection, name, provider, syncing, onSyncing }: ConnectionMenuProps) {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const live = useLive();
  const router = useRouter();
  const { notify } = useNotify();
  const screen = useWindowDimensions();
  const trigger = useRef<PressableInstance>(null);
  const [shown, setShown] = useState(false);
  // kept after closing: the menu is still on screen while the modal fades out, and would jump to the corner without it
  const [at, setAt] = useState<{ top?: number; bottom?: number; left: number } | null>(null);
  const [step, setStep] = useState<Step>('menu');
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // only someone who can post can change what is connected, as on the web
  if (!live.canPost) return null;

  const reconnects = !!provider?.available && (provider.flow === 'credentials' || provider.flow === 'plaid_link') && provider.id !== 'wallet';

  const open = () => {
    trigger.current?.measureInWindow((x, y, width, height) => {
      const left = Math.max(space.md, Math.min(x + width - MENU, screen.width - MENU - space.md));
      // under the dots, or above them when they are low on the screen
      setAt(y > screen.height * 0.6 ? { bottom: screen.height - y + 4, left } : { top: y + height + 4, left });
      setStep('menu');
      setError(null);
      setShown(true);
    });
  };
  const close = () => {
    if (!busy) setShown(false);
  };
  /** Put the menu away, then do something that shows a screen of its own. */
  const after = (work: () => void) => {
    setShown(false);
    setTimeout(work, 350);
  };

  const reload = () =>
    Promise.all([
      fetchQuery(queries.connections(api), live.booksVersion, true),
      fetchQuery(queries.cash(api), live.ledgerVersion, true),
      fetchQuery(queries.transactions(api), live.booksVersion, true),
    ]).catch(() => undefined);

  const sync = async () => {
    setShown(false);
    onSyncing(true);
    try {
      const { newTransactions, syncing: still, arriving } = await api.sync(connection.id);
      notify({
        tone: 'success',
        title: `${name} synced`,
        body: still
          ? 'Its first transactions are still coming in.'
          : newTransactions === 0
            ? arriving
              ? 'Still checking the wallet: anything new shows up by itself.'
              : 'Nothing new.'
            : `${newTransactions} new ${newTransactions === 1 ? 'transaction' : 'transactions'}.`,
      });
    } catch (err) {
      notify({ tone: 'error', title: `${name} could not sync`, body: describeError(err) });
    }
    await reload();
    onSyncing(false);
  };

  // a wallet's Sync ledger: every transaction read again from Awaken, in batches, and booked to match
  const syncLedger = async () => {
    setShown(false);
    onSyncing(true);
    try {
      const { ledger } = await api.syncLedger(connection.id);
      const changed = ledger ? ledger.booked + ledger.rebooked : 0;
      notify({
        tone: 'success',
        title: `${name} ledger synced`,
        body: !ledger
          ? 'Nothing to read yet.'
          : `${ledger.read} read again. ${changed ? `${changed} booked` : 'The books already matched'}${
              ledger.waiting ? `, ${ledger.waiting} waiting on account mapping (Settings → Crypto on the web)` : ''
            }.`,
      });
    } catch (err) {
      notify({ tone: 'error', title: `${name} ledger could not sync`, body: describeError(err) });
    }
    await reload();
    onSyncing(false);
  };

  /** The bank's own sign-in again, on Plaid's pages; a provider that takes a key gets the form it was added with. */
  const reconnect = async () => {
    if (provider?.flow !== 'plaid_link') {
      router.push({ pathname: '/add-account', params: { reconnect: connection.id } });
      return;
    }
    try {
      const redirect = Linking.createURL('plaid');
      const link = await api.plaidHostedLink(redirect, connection.id);
      await WebBrowser.openAuthSessionAsync(link.url, redirect);
      const { finished } = await api.plaidHostedResult(link.linkToken);
      if (!finished) return;
      await api.reconnect(connection.id, null);
      notify({ tone: 'success', title: `${name} reconnected`, body: 'It is syncing now.' });
      await reload();
    } catch (err) {
      notify({ tone: 'error', title: `${name} could not reconnect`, body: describeError(err) });
    }
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
      setShown(false);
    } catch (err) {
      setError(describeError(err));
    }
    setBusy(false);
  };

  const editing = step === 'accounts' ? connection.accounts.map((a) => ({ id: a.id, name: a.name })) : [{ id: connection.id, name: connection.displayName }];
  const edited = editing.map((e) => ({ ...e, next: (names[e.id] ?? e.name).trim() }));
  const save = () =>
    run(async () => {
      for (const e of edited) {
        if (e.next === e.name) continue;
        if (step === 'accounts') await api.renameSourceAccount(e.id, e.next);
        else await api.renameConnection(e.id, e.next);
      }
    });

  const disconnect = () =>
    run(async () => {
      await api.disconnect(connection.id);
      notify({ tone: 'success', title: `${name} disconnected` });
    });

  const edit = (next: Step) => {
    setNames({});
    setStep(next);
  };
  const items: { label: string; note?: string; danger?: boolean; onPress: () => void }[] = [
    { label: 'Sync now', onPress: () => void sync() },
    ...(connection.provider === 'wallet' ? [{ label: 'Sync ledger', note: 'Read every transaction again', onPress: () => void syncLedger() }] : []),
    ...(reconnects && !connection.paused
      ? [{ label: 'Reconnect', note: provider?.flow === 'plaid_link' ? 'Sign in to the bank again' : 'Save a new key', onPress: () => after(() => void reconnect()) }]
      : []),
    { label: 'Rename', onPress: () => edit('rename') },
    ...(connection.accounts.length > 0
      ? [{ label: connection.accounts.length === 1 ? 'Edit account name' : 'Edit account names', onPress: () => edit('accounts') }]
      : []),
    { label: 'Disconnect', danger: true, onPress: () => setStep('disconnect') },
  ];

  return (
    <>
      <Pressable
        ref={trigger}
        onPress={open}
        disabled={syncing}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`More for ${name}`}
        accessibilityState={{ expanded: shown, busy: syncing }}
        style={({ pressed }) => [s.trigger, pressed && s.pressed, syncing && { opacity: 0.4 }]}
      >
        <MoreIcon size={20} color={t.textSecondary} />
      </Pressable>
      <Modal
        visible={shown}
        transparent
        animationType="fade"
        statusBarTranslucent
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}
        onRequestClose={close}
      >
        {step === 'menu' ? (
          <>
            <Pressable style={s.fill} onPress={close} accessibilityRole="button" accessibilityLabel="Close" />
            <View style={[s.menu, at]} accessibilityRole="menu" accessibilityViewIsModal>
              {items.map((item) => (
                <View key={item.label}>
                  {item.danger ? <Hairline /> : null}
                  <Pressable onPress={item.onPress} accessibilityRole="menuitem" accessibilityLabel={item.label} style={({ pressed }) => [s.item, pressed && s.pressed]}>
                    <Text style={[s.itemLabel, item.danger && { color: t.negative }]}>{item.label}</Text>
                    {item.note ? <Text style={s.itemNote}>{item.note}</Text> : null}
                  </Pressable>
                </View>
              ))}
            </View>
          </>
        ) : (
          <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <View style={s.middle}>
              <Pressable style={[s.fill, s.dim]} onPress={close} accessibilityRole="button" accessibilityLabel="Close" />
              <View style={s.dialog} accessibilityViewIsModal>
                <ScrollView bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={s.form}>
                  <Text style={s.title} accessibilityRole="header">
                    {step === 'disconnect' ? `Disconnect ${name}?` : step === 'rename' ? 'Rename' : 'Edit account names'}
                  </Text>
                  {step === 'disconnect' ? (
                    <Text style={s.body}>
                      New transactions will stop arriving. Everything already imported, and every entry posted from it, stays in your books.
                    </Text>
                  ) : (
                    editing.map((e, i) => (
                      <Field
                        key={e.id}
                        label={step === 'rename' ? 'Name' : e.name}
                        value={names[e.id] ?? e.name}
                        onChangeText={(next) => setNames((cur) => ({ ...cur, [e.id]: next }))}
                        autoFocus={i === 0}
                        maxLength={120}
                        returnKeyType="done"
                        help={step === 'accounts' && i === editing.length - 1 ? 'The ledger account each one posts to takes the same name.' : undefined}
                      />
                    ))
                  )}
                  {error ? (
                    <Text style={s.error} accessibilityRole="alert">
                      {error}
                    </Text>
                  ) : null}
                  <View style={s.buttons}>
                    <Button label="Cancel" variant="secondary" style={{ flex: 1 }} disabled={busy} onPress={close} />
                    {step === 'disconnect' ? (
                      <Button label="Disconnect" variant="danger" style={{ flex: 1 }} loading={busy} onPress={() => void disconnect()} />
                    ) : (
                      <Button label="Save" style={{ flex: 1 }} loading={busy} disabled={edited.some((e) => !e.next)} onPress={() => void save()} />
                    )}
                  </View>
                </ScrollView>
              </View>
            </View>
          </KeyboardAvoidingView>
        )}
      </Modal>
    </>
  );
}
