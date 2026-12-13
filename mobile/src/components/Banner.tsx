import { useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useNotify } from '@/lib/notify';
import { radius, space, themed, type, useTheme } from '@/lib/theme';

import { ChevronRight } from './icons';

const useStyles = themed((t) => ({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    paddingHorizontal: space.md,
    alignItems: 'center',
    pointerEvents: 'box-none',
  },
  banner: {
    width: '100%',
    maxWidth: 520,
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: radius.lg,
    // no shadow anywhere in the brand: the banner stands off the page by being the inverse of it
    backgroundColor: t.primary,
  },
  mark: { width: 8, height: 8, borderRadius: 4 },
  title: { ...type.smallStrong, color: t.onPrimary },
  body: { ...type.small, color: t.onPrimary, opacity: 0.72, marginTop: 1 },
  action: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: t.onPrimary,
  },
  actionLabel: { ...type.smallStrong, color: t.primary },
}));

/** The one in-app banner: live events, confirmations and errors. Tap to follow it, or to dismiss. */
export function Banner() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { notice, dismiss } = useNotify();
  if (!notice) return null;

  const mark = notice.tone === 'error' ? t.negativeOnPrimary : notice.tone === 'success' ? t.positiveOnPrimary : t.gold;
  const onPress = () => {
    const href = notice.href;
    dismiss();
    if (href) router.navigate(href);
  };

  return (
    <View style={[s.wrap, { paddingTop: insets.top + space.sm }]}>
      <Pressable
        key={notice.id}
        onPress={onPress}
        accessibilityRole={notice.tone === 'error' ? 'alert' : 'button'}
        accessibilityLiveRegion="polite"
        accessibilityLabel={[notice.title, notice.body].filter(Boolean).join('. ')}
        accessibilityHint={notice.href ? 'Opens it' : 'Dismisses this message'}
        style={s.banner}
      >
        <View style={[s.mark, { backgroundColor: mark }]} />
        <View style={{ flex: 1 }}>
          <Text style={s.title} numberOfLines={2}>
            {notice.title}
          </Text>
          {notice.body ? (
            <Text style={s.body} numberOfLines={3}>
              {notice.body}
            </Text>
          ) : null}
        </View>
        {notice.action ? (
          <View style={{ gap: space.xs }}>
            {[notice.action, notice.secondAction].map((a, i) =>
              a ? (
                <Pressable
                  key={i}
                  onPress={() => {
                    dismiss();
                    a.onPress();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={a.label}
                  hitSlop={4}
                  style={({ pressed }) => [s.action, pressed && { opacity: 0.8 }]}
                >
                  <Text style={s.actionLabel}>{a.label}</Text>
                </Pressable>
              ) : null,
            )}
          </View>
        ) : notice.href ? (
          <ChevronRight size={18} color={t.onPrimary} />
        ) : null}
      </Pressable>
    </View>
  );
}
