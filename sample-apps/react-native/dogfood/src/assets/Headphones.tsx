import React from 'react';
import { Svg, Path } from 'react-native-svg';

import type { ColorValue } from 'react-native';

type Props = {
  color: ColorValue;
  size: number;
};

const Headphones = ({ color, size }: Props) => (
  <Svg viewBox="0 0 24 24" width={size} height={size}>
    <Path
      d="M12 3a9 9 0 0 0-9 9v7c0 1.1.9 2 2 2h4v-8H5v-1c0-3.87 3.13-7 7-7s7 3.13 7 7v1h-4v8h4c1.1 0 2-.9 2-2v-7a9 9 0 0 0-9-9Z"
      fill={color}
    />
  </Svg>
);

export default Headphones;
