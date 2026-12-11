import { useState, type Ref } from 'react';
import { Text, TextInput, View, type TextInputInstance, type TextInputProps } from 'react-native';

import { noFocusRing, radius, space, themed, touch, type, useTheme } from '@/lib/theme';

const useStyles = themed((t) => ({
  label: { ...type.caption, color: t.textSecondary, marginBottom: 6, marginLeft: 2 },
  input: {
    ...type.body,
    lineHeight: undefined,
    minHeight: touch,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: radius.md,
    // the web's inputs: a firmer line than a card's, darkening to the text colour on focus
    borderWidth: 1,
    borderColor: t.line,
    backgroundColor: t.surface,
    color: t.text,
    // the border shows focus; browsers would otherwise add their own ring
    ...noFocusRing,
  },
  focused: { borderColor: t.text },
  help: { ...type.captionRegular, color: t.textTertiary, marginTop: 6, marginLeft: 2 },
}));

interface FieldProps extends TextInputProps {
  label: string;
  help?: string;
  ref?: Ref<TextInputInstance>;
}

/** A labelled text input. The label is also its accessibility name. */
export function Field({ label, help, style, ref, onFocus, onBlur, ...input }: FieldProps) {
  const s = useStyles();
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        placeholderTextColor={t.textTertiary}
        selectionColor={t.text}
        style={[s.input, style, focused && s.focused]}
        {...input}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
      />
      {help ? <Text style={s.help}>{help}</Text> : null}
    </View>
  );
}
