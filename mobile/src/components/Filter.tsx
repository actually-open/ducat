import { Modal, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { hairlineWidth, radius, space, themed, touch, type, useTheme } from '@/lib/theme';

import { ChevronDown, CloseIcon } from './icons';
import { SelectedMark } from './ui';

const CHIP = 36;

const useStyles = themed((t) => ({
  chip: {
    height: CHIP,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: t.line,
    backgroundColor: t.surface,
  },
  chipSet: { backgroundColor: t.primary, borderColor: t.primary },
  chipMain: { height: CHIP, flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 14, paddingRight: 10 },
  chipMainSet: { paddingRight: 4 },
  chipLabel: { ...type.smallMedium, color: t.text, maxWidth: 180 },
  chipLabelSet: { color: t.onPrimary },
  chipClear: { height: CHIP, justifyContent: 'center', paddingLeft: 4, paddingRight: 11 },
  pressed: { opacity: 0.6 },

  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: t.overlay },
  // a phone: the choices rise from the bottom edge. A wide screen: a card in the middle
  low: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: space.md },
  middle: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: space.xl },
  sheet: {
    backgroundColor: t.surface,
    borderRadius: radius.lg,
    borderCurve: 'continuous',
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    overflow: 'hidden',
    maxHeight: '70%',
  },
  sheetWide: { width: 360 },
  sheetTitle: { ...type.overline, color: t.textSecondary, paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.sm },
  option: {
    minHeight: touch,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  optionPressed: { backgroundColor: t.pressed },
  optionLabel: { ...type.body, color: t.text, flexShrink: 1 },
  optionLabelSelected: { ...type.bodyMedium },
}));

interface FilterChipProps {
  /** What it filters by: "Status". Shown until something is chosen. */
  label: string;
  /** The choice in force, or null when the filter is off. */
  value: string | null;
  onPress: () => void;
  onClear: () => void;
}

/** One filter. Off, it names what it filters by; on, it is filled, shows the choice, and has a cross to take it off. */
export function FilterChip({ label, value, onPress, onClear }: FilterChipProps) {
  const s = useStyles();
  const t = useTheme();
  return (
    <View style={[s.chip, value ? s.chipSet : null]}>
      <Pressable
        onPress={onPress}
        hitSlop={{ top: 6, bottom: 6 }}
        accessibilityRole="button"
        accessibilityLabel={value ? `${label}: ${value}` : label}
        accessibilityHint="Shows the choices"
        style={({ pressed }) => [s.chipMain, value ? s.chipMainSet : null, pressed && s.pressed]}
      >
        <Text style={[s.chipLabel, value ? s.chipLabelSet : null]} numberOfLines={1}>
          {value ?? label}
        </Text>
        {value ? null : <ChevronDown size={16} color={t.textSecondary} />}
      </Pressable>
      {value ? (
        <Pressable
          onPress={onClear}
          hitSlop={{ top: 6, bottom: 6, right: 6 }}
          accessibilityRole="button"
          accessibilityLabel={`Clear the ${label.toLowerCase()} filter`}
          style={({ pressed }) => [s.chipClear, pressed && s.pressed]}
        >
          <CloseIcon size={14} color={t.onPrimary} strong />
        </Pressable>
      ) : null}
    </View>
  );
}

interface OptionSheetProps<T extends string> {
  visible: boolean;
  title: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onSelect: (value: T) => void;
  onClose: () => void;
}

/** A short list to pick one thing from, over the screen it belongs to. */
export function OptionSheet<T extends string>({ visible, title, options, value, onSelect, onClose }: OptionSheetProps<T>) {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const wide = useWindowDimensions().width >= 640;
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}
      onRequestClose={onClose}
    >
      <View style={wide ? s.middle : [s.low, { paddingBottom: Math.max(insets.bottom, space.md) }]}>
        <Pressable style={s.backdrop} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
        <View style={[s.sheet, wide ? s.sheetWide : null]} accessibilityViewIsModal>
          <Text style={s.sheetTitle} accessibilityRole="header">
            {title}
          </Text>
          <ScrollView bounces={false} contentContainerStyle={{ paddingBottom: space.sm }}>
            {options.map((option) => {
              const selected = option.value === value;
              return (
                <Pressable
                  key={option.value}
                  onPress={() => onSelect(option.value)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={option.label}
                  style={({ pressed }) => [s.option, pressed && s.optionPressed]}
                >
                  <Text style={[s.optionLabel, selected && s.optionLabelSelected]} numberOfLines={1}>
                    {option.label}
                  </Text>
                  {selected ? <SelectedMark /> : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
