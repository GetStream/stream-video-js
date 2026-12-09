import React from 'react';
import { Svg, Path } from 'react-native-svg';

import type { ColorValue } from 'react-native';

type Props = {
  color: ColorValue;
  size: number;
};

const MusicNote = ({ color, size }: Props) => (
  <Svg viewBox="0 0 24 24" width={size} height={size}>
    <Path
      d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6Z"
      fill={color}
    />
  </Svg>
);

export default MusicNote;
