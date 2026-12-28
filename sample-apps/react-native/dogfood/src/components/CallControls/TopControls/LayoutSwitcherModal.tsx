import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import {
  Dimensions,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useTheme } from '@stream-io/video-react-native-sdk';
import { Grid } from '../../../assets/Grid';
import { SpotLight } from '../../../assets/Spotlight';
import type { Layout } from '../../../contexts/LayoutContext';
import { useLayout } from '../../../contexts/LayoutContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface AnchorPosition {
  x: number;
  y: number;
  height: number;
}

interface PopupComponentProps {
  anchorPosition?: AnchorPosition | null;
  isVisible: boolean;
  onClose: () => void;
}

const LayoutSwitcherModal: React.FC<PopupComponentProps> = ({
  isVisible,
  onClose,
  anchorPosition,
}) => {
  const {
    theme: { semantics, components },
  } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useStyles();
  const [popupPosition, setPopupPosition] = useState({ top: 0, left: 0 });
  const { selectedLayout, onLayoutSelection } = useLayout();
  const topInset = insets.top;
  const leftInset = insets.left;

  useEffect(() => {
    if (isVisible && anchorPosition) {
      const windowHeight = Dimensions.get('window').height;
      const windowWidth = Dimensions.get('window').width;
      let top = anchorPosition.y + anchorPosition.height / 2 + topInset;
      let left = anchorPosition.x + leftInset + 6;

      // Ensure the popup stays within the screen bounds
      if (top + 150 > windowHeight) {
        top = anchorPosition.y - 150;
      }
      if (left + 200 > windowWidth) {
        left = windowWidth - 200;
      }

      setPopupPosition({ top, left });
    }
  }, [isVisible, anchorPosition, topInset, leftInset]);

  if (!isVisible || !anchorPosition) {
    return null;
  }

  const onPressHandler = (layout: Layout) => {
    onLayoutSelection(layout);
    onClose();
  };

  return (
    <Modal
      transparent
      visible={isVisible}
      onRequestClose={onClose}
      supportedOrientations={['portrait', 'landscape']}
    >
      <TouchableOpacity style={styles.overlay} onPress={onClose}>
        <View
          style={[
            styles.modal,
            { top: popupPosition.top, left: popupPosition.left },
          ]}
        >
          <TouchableOpacity
            style={[
              styles.button,
              selectedLayout === 'grid' && styles.selectedButton,
            ]}
            onPress={() => onPressHandler('grid')}
          >
            <Grid
              size={components.iconSizeMd}
              color={semantics.accentPrimary}
            />
            <Text style={styles.buttonText}>Grid</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.button,
              selectedLayout === 'spotlight' && styles.selectedButton,
            ]}
            onPress={() => onPressHandler('spotlight')}
          >
            <SpotLight
              size={components.iconSizeMd}
              color={semantics.accentPrimary}
            />
            <Text style={styles.buttonText}>Spotlight</Text>
          </TouchableOpacity>
        </View>
      </TouchableOpacity>
    </Modal>
  );
};

const useStyles = () => {
  const {
    theme: { primitives, semantics },
  } = useTheme();

  return useMemo(
    () =>
      StyleSheet.create({
        overlay: {
          flex: 1,
        },
        modal: {
          position: 'absolute',
          width: 212,
          backgroundColor: semantics.backgroundCoreApp,
          borderRadius: primitives.radiusMd,
          padding: primitives.spacingMd,
          gap: primitives.spacingSm,
        },
        button: {
          backgroundColor: semantics.backgroundCoreApp,
          borderRadius: primitives.radiusLg,
          borderWidth: 1,
          borderColor: semantics.backgroundUtilityDisabled,
          flexDirection: 'row',
          justifyContent: 'flex-start',
          alignItems: 'center',
          paddingHorizontal: primitives.spacingMd,
          paddingVertical: primitives.spacingSm,
        },
        selectedButton: {
          backgroundColor: semantics.accentPrimary,
        },
        buttonText: {
          color: semantics.textPrimary,
          textAlign: 'center',
          fontWeight: '600',
          marginTop: 2,
          marginLeft: primitives.spacingXs,
        },
      }),
    [primitives, semantics],
  );
};

export default LayoutSwitcherModal;
