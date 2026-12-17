import type { ColorValue } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

interface IconProps {
  size?: number;
  color: ColorValue;
  /** A slightly heavier stroke. */
  strong?: boolean;
}

/** Line icons drawn on a 24-unit grid, in one stroke weight. */
function Icon({ size = 24, color, strong, children }: IconProps & { children: React.ReactNode }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strong ? 2 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </Svg>
  );
}

export const ChevronRight = (p: IconProps) => (
  <Icon {...p}>
    <Path d="m9.5 6 6 6-6 6" />
  </Icon>
);

export const ChevronDown = (p: IconProps) => (
  <Icon {...p}>
    <Path d="m6 9.5 6 6 6-6" />
  </Icon>
);

export const CloseIcon = (p: IconProps) => (
  <Icon {...p}>
    <Path d="M6 6l12 12M18 6 6 18" />
  </Icon>
);

export const PlusIcon = (p: IconProps) => (
  <Icon {...p}>
    <Path d="M12 5.5v13M5.5 12h13" />
  </Icon>
);

export const MoreIcon = ({ size = 24, color }: IconProps) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
    <Circle cx="5.5" cy="12" r="1.8" />
    <Circle cx="12" cy="12" r="1.8" />
    <Circle cx="18.5" cy="12" r="1.8" />
  </Svg>
);

export const CheckIcon = (p: IconProps) => (
  <Icon {...p}>
    <Path d="m5 12.5 4.5 4.5L19 7.5" />
  </Icon>
);

export const SearchIcon = (p: IconProps) => (
  <Icon {...p}>
    <Circle cx="11" cy="11" r="6" />
    <Path d="m20 20-4.5-4.5" />
  </Icon>
);

export const ArrowUp = (p: IconProps) => (
  <Icon {...p}>
    <Path d="M12 19V5M6 11l6-6 6 6" />
  </Icon>
);
