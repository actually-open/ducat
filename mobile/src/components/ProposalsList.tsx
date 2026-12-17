import { formatMoney, type Proposal, type ProposalKind } from '@florin/shared';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';

import { ChevronRight } from '@/components/icons';
import { Bone, CardBones, Placeholder } from '@/components/Skeleton';
import { useScrollbar, useTabBarSpace } from '@/components/TabBar';
import { Button, Card, Empty, Hairline, Note } from '@/components/ui';
import { useLive } from '@/lib/live';
import { useNotify } from '@/lib/notify';
import { queries } from '@/lib/queries';
import { describeError, useApi } from '@/lib/session';
import { font, hairlineWidth, noFocusRing, radius, space, tabular, themed, touch, type, useTheme } from '@/lib/theme';
import { useLoad } from '@/lib/useLoad';

const useStyles = themed((t) => ({
  content: { paddingHorizontal: space.lg, gap: space.lg },
  head: { padding: space.lg, gap: space.sm },
  byline: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  avatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: t.gold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { ...type.captionStrong, color: t.onGold },
  actor: { ...type.smallStrong, color: t.text },
  via: { ...type.captionRegular, color: t.textSecondary },
  kind: { ...type.overline, color: t.textSecondary, marginTop: space.xs },
  summary: { ...type.bodyStrong, color: t.text },
  reasoning: { ...type.small, color: t.textSecondary },
  more: {
    ...type.smallMedium,
    color: t.text,
    textDecorationLine: 'underline',
    paddingVertical: 6,
  },
  lines: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: 6 },
  lineRow: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  lineHead: { ...type.caption, color: t.textTertiary },
  lineAccount: { ...type.small, color: t.text, flex: 1 },
  lineCode: { color: t.textTertiary },
  lineSide: { ...type.caption, color: t.textTertiary },
  lineAmount: {
    ...type.small,
    ...tabular,
    color: t.text,
    minWidth: 84,
    textAlign: 'right',
  },
  comments: {
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: space.sm,
  },
  comment: { ...type.small, color: t.textSecondary },
  commentAuthor: { ...font('semibold'), color: t.text },
  actions: { padding: space.lg, gap: space.md },
  input: {
    ...type.body,
    lineHeight: undefined,
    minHeight: touch,
    maxHeight: 120,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    borderRadius: radius.md,
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    backgroundColor: t.surface,
    color: t.text,
    ...noFocusRing,
  },
  buttons: { flexDirection: 'row', gap: space.md },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  toggleText: { ...type.smallMedium, color: t.textSecondary, flex: 1 },
}));

const kinds: Record<ProposalKind, string> = {
  categorize: 'Categorize a transaction',
  recategorize: 'Recategorize a transaction',
  journal_entry: 'Journal entry',
  transfer: 'Match a transfer',
  rule: 'New rule',
  account_change: 'Chart of accounts change',
  reverse: 'Reverse an entry',
  amortize: 'Spread a payment over months',
  unamortize: 'Stop spreading a payment',
};

const channels: Record<string, string> = {
  mcp: 'MCP',
  imessage: 'iMessage',
  web: 'the web app',
  mobile: 'the mobile app',
  api: 'the API',
  system: 'Ducat',
};

function ago(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

/** What agents have asked to do and a person has not yet decided: the second half of the Review tab. */
export function ProposalsList() {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const live = useLive();
  const bottom = useTabBarSpace();
  const scrollbar = useScrollbar();
  const proposals = useLoad<Proposal[]>(queries.proposals(api), live.proposalsVersion);
  const list = proposals.data ?? [];

  const refresh = async () => {
    await Promise.all([proposals.refresh(), live.refreshCounts()]);
  };
  const remove = (id: string) => {
    proposals.setData((current) => current?.filter((p) => p.id !== id) ?? null);
    live.adjustCounts({ proposals: -1 });
    void live.refreshCounts();
  };

  if (proposals.loading && !proposals.data) {
    return (
      <Placeholder label="Loading proposals" style={s.content}>
        {[0, 1, 2].map((i) => (
          <CardBones key={i} style={s.head}>
            <View style={s.byline}>
              <Bone width={28} height={28} round={14} />
              <Bone width={110} />
            </View>
            <Bone width={140} height={10} style={{ marginTop: space.xs }} />
            <Bone width="85%" height={14} />
            <Bone width="60%" />
            <View style={[s.buttons, { marginTop: space.md }]}>
              <Bone width={undefined} height={touch} round={radius.pill} style={{ flex: 1 }} />
              <Bone width={undefined} height={touch} round={radius.pill} style={{ flex: 1 }} />
            </View>
          </CardBones>
        ))}
      </Placeholder>
    );
  }
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={[s.content, { paddingBottom: bottom }]}
        showsVerticalScrollIndicator={scrollbar}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={proposals.refreshing} onRefresh={refresh} tintColor={t.textTertiary} />}
      >
        {proposals.error ? (
          <Note tone="error" title={proposals.data ? 'Showing what was loaded before' : "Couldn't load proposals"}>
            {proposals.error}
          </Note>
        ) : null}
        {!live.canPost && list.length > 0 ? (
          <Note>You have view-only access to this company, so you can read proposals but not decide them.</Note>
        ) : null}
        {list.length === 0 && !proposals.error ? <Empty title="Nothing to approve" /> : null}
        {list.map((proposal) => (
          <ProposalCard key={proposal.id} proposal={proposal} currency={live.currency} canDecide={live.canPost} onResolved={remove} />
        ))}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

interface ProposalCardProps {
  proposal: Proposal;
  currency: string;
  canDecide: boolean;
  onResolved: (id: string) => void;
}

function ProposalCard({ proposal, currency, canDecide, onResolved }: ProposalCardProps) {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const { notify } = useNotify();
  const [expanded, setExpanded] = useState(false);
  // what it would post and what people said about it fold away under the summary
  const [open, setOpen] = useState(false);
  const [commenting, setCommenting] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (decision: 'approve' | 'reject') => {
    if (busy) return;
    setBusy(decision);
    setError(null);
    const note = comment.trim() || undefined;
    try {
      if (decision === 'approve') await api.approveProposal(proposal.id, note);
      else await api.rejectProposal(proposal.id, note);
      notify({
        tone: 'success',
        title: decision === 'approve' ? 'Approved' : 'Rejected',
        body: proposal.summary,
      });
      onResolved(proposal.id);
    } catch (err) {
      setError(describeError(err));
      setBusy(null);
    }
  };

  const channel = channels[proposal.channel] ?? proposal.channel;
  const long = (proposal.reasoning?.length ?? 0) > 180;
  const money = (n: number) => (n ? formatMoney(n, currency) : '');

  return (
    <Card>
      <View style={s.head}>
        <View style={s.byline}>
          <View style={s.avatar}>
            <Text style={s.avatarText}>{(proposal.actorLabel.trim()[0] ?? '?').toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.actor} numberOfLines={1}>
              {proposal.actorLabel}
            </Text>
            <Text style={s.via} numberOfLines={1}>
              {proposal.actorKind === 'agent' ? 'Agent' : proposal.actorKind === 'user' ? 'Person' : proposal.actorKind} via {channel} ·{' '}
              {ago(proposal.createdAt)}
            </Text>
          </View>
        </View>
        <Text style={s.kind}>
          {kinds[proposal.kind] ?? proposal.kind}
          {proposal.confidence !== null ? ` · ${Math.round(proposal.confidence * 100)}% confident` : ''}
        </Text>
        <Text style={s.summary}>{proposal.summary}</Text>
        {proposal.reasoning ? (
          <View>
            <Text style={s.reasoning} numberOfLines={expanded || !long ? undefined : 3}>
              {proposal.reasoning}
            </Text>
            {long ? (
              <Pressable onPress={() => setExpanded((v) => !v)} accessibilityRole="button" hitSlop={6}>
                <Text style={s.more}>{expanded ? 'Show less' : 'Show all of the reasoning'}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {proposal.changeSet ? <Text style={s.via}>Part of change set "{proposal.changeSet}"</Text> : null}
      </View>

      <Hairline />
      <Pressable onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={s.toggle}>
        <Text style={s.toggleText}>
          Details
          {proposal.comments.length > 0 ? ` · ${proposal.comments.length} comment${proposal.comments.length === 1 ? '' : 's'}` : ''}
        </Text>
        <View style={{ transform: [{ rotate: open ? '-90deg' : '90deg' }] }}>
          <ChevronRight size={16} color={t.textTertiary} />
        </View>
      </Pressable>
      {open ? (
        <>
          <Hairline />
          {proposal.preview.length > 0 ? (
            <View style={s.lines} accessibilityLabel="Lines this would post">
              <Text style={s.lineHead}>Would post</Text>
              {proposal.preview.map((line, i) => (
                <View
                  key={`${line.accountId}-${i}`}
                  style={s.lineRow}
                  accessible
                  accessibilityLabel={`${line.accountName}, ${line.debit ? `debit ${money(line.debit)}` : `credit ${money(line.credit)}`}`}
                >
                  <Text style={s.lineAccount}>
                    <Text style={s.lineCode}>{line.accountCode} </Text>
                    {line.accountName}
                  </Text>
                  {/* one amount column: two would leave the account name a third of the card */}
                  <Text style={s.lineSide}>{line.debit ? 'Debit' : 'Credit'}</Text>
                  <Text style={s.lineAmount}>{money(line.debit || line.credit)}</Text>
                </View>
              ))}
            </View>
          ) : (
            <View style={s.lines}>
              <Text style={s.reasoning}>
                {proposal.kind === 'rule' || proposal.kind === 'account_change'
                  ? 'This changes setup rather than posting an entry, so there are no ledger lines to preview.'
                  : 'No preview of ledger lines is available for this proposal.'}
              </Text>
            </View>
          )}

          {proposal.comments.length > 0 ? (
            <>
              <Hairline />
              <View style={s.comments}>
                {proposal.comments.map((c) => (
                  <Text key={c.id} style={s.comment}>
                    <Text style={s.commentAuthor}>{c.actorLabel}: </Text>
                    {c.body}
                  </Text>
                ))}
              </View>
            </>
          ) : null}
        </>
      ) : null}

      {canDecide ? (
        <>
          <Hairline />
          <View style={s.actions}>
            {error ? <Note tone="error">{error}</Note> : null}
            {!open && !commenting ? null : commenting ? (
              <TextInput
                value={comment}
                onChangeText={setComment}
                placeholder="Comment (optional)"
                placeholderTextColor={t.textTertiary}
                selectionColor={t.text}
                multiline
                autoFocus
                editable={!busy}
                accessibilityLabel="Comment, optional"
                style={s.input}
              />
            ) : (
              <Pressable onPress={() => setCommenting(true)} accessibilityRole="button" hitSlop={6}>
                <Text style={[s.more, { paddingVertical: 0 }]}>Add a comment</Text>
              </Pressable>
            )}
            <View style={s.buttons}>
              <Button
                label="Reject"
                variant="danger"
                style={{ flex: 1 }}
                loading={busy === 'reject'}
                disabled={busy === 'approve'}
                onPress={() => void decide('reject')}
              />
              <Button
                label="Approve"
                style={{ flex: 1 }}
                loading={busy === 'approve'}
                disabled={busy === 'reject'}
                onPress={() => void decide('approve')}
              />
            </View>
          </View>
        </>
      ) : null}
    </Card>
  );
}
