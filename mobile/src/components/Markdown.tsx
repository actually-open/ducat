import { Fragment, type ReactNode } from 'react';
import { Text, View, type TextStyle } from 'react-native';

import { font, hairlineWidth, mono, radius, space, tabular, themed, type } from '@/lib/theme';

const useStyles = themed((t) => ({
  block: { gap: space.sm },
  p: { ...type.body, color: t.text },
  h: { ...type.bodyStrong, color: t.text, marginTop: space.xs },
  li: { flexDirection: 'row', gap: space.sm },
  marker: { ...type.body, ...tabular, color: t.textTertiary, minWidth: 14 },
  code: { ...mono, fontSize: 14, letterSpacing: 0, backgroundColor: t.sunken },
  pre: { ...mono, fontSize: 13, lineHeight: 19, letterSpacing: 0, color: t.text, backgroundColor: t.sunken, padding: space.md, borderRadius: radius.sm },
  table: { borderWidth: hairlineWidth, borderColor: t.hairline, borderRadius: radius.sm, overflow: 'hidden' },
  tr: { flexDirection: 'row', borderTopWidth: hairlineWidth, borderTopColor: t.hairline },
  td: { ...type.small, ...tabular, color: t.text, flex: 1, paddingHorizontal: space.sm, paddingVertical: 6 },
  th: { ...font('semibold'), color: t.textSecondary },
}));

/** **bold**, *italic*, `code` and [links](shown as their text). */
function inline(text: string, codeStyle: TextStyle): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*([^*]+)\*\*|`([^`]+)`|\*([^*\s][^*]*)\*|\[([^\]]+)\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const key = `${match.index}`;
    if (match[2] !== undefined) out.push(<Text key={key} style={font('semibold')}>{match[2]}</Text>);
    else if (match[3] !== undefined) out.push(<Text key={key} style={codeStyle}>{match[3]}</Text>);
    else if (match[4] !== undefined) out.push(<Text key={key} style={{ fontStyle: 'italic' }}>{match[4]}</Text>);
    else out.push(match[5]);
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const isDivider = (line: string) => /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-');

/**
 * Enough Markdown for the assistant's answers: paragraphs, headings, lists,
 * tables and code. Anything else is shown as written.
 */
export function Markdown({ children }: { children: string }) {
  const s = useStyles();
  const lines = children.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) {
      blocks.push(
        <Text key={blocks.length} style={s.p}>
          {inline(paragraph.join(' '), s.code)}
        </Text>,
      );
      paragraph = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith('```')) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith('```'); i++) body.push(lines[i]!);
      blocks.push(
        <Text key={blocks.length} style={s.pre}>
          {body.join('\n')}
        </Text>,
      );
      continue;
    }
    if (isTableRow(line)) {
      flush();
      const rows: string[][] = [];
      for (; i < lines.length && isTableRow(lines[i]!); i++) if (!isDivider(lines[i]!)) rows.push(cells(lines[i]!));
      i--;
      blocks.push(
        <View key={blocks.length} style={s.table}>
          {rows.map((row, r) => (
            <View key={r} style={[s.tr, r === 0 && { borderTopWidth: 0 }]}>
              {row.map((cell, c) => (
                <Text key={c} style={[s.td, r === 0 && s.th, c > 0 && { textAlign: 'right' }]}>
                  {inline(cell, s.code)}
                </Text>
              ))}
            </View>
          ))}
        </View>,
      );
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push(
        <Text key={blocks.length} style={s.h}>
          {inline(heading[1]!, s.code)}
        </Text>,
      );
    } else if (bullet || numbered) {
      flush();
      blocks.push(
        <View key={blocks.length} style={s.li}>
          <Text style={s.marker}>{numbered ? `${numbered[1]}.` : '•'}</Text>
          <Text style={[s.p, { flex: 1 }]}>{inline((bullet ? bullet[1] : numbered![2])!, s.code)}</Text>
        </View>,
      );
    } else if (line.trim() === '') {
      flush();
    } else {
      paragraph.push(line.trim());
    }
  }
  flush();

  return (
    <View style={s.block}>
      {blocks.map((block, i) => (
        <Fragment key={i}>{block}</Fragment>
      ))}
    </View>
  );
}
