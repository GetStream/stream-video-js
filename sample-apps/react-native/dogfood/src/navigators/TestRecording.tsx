import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { TestRecordingStackParamList } from '../../types';
import { TestRecordingScreen } from '../screens/TestRecording/TestRecordingScreen';
import { TestRecordingResultsScreen } from '../screens/TestRecording/TestRecordingResultsScreen';
import { NavigationHeader } from '../components/NavigationHeader';

const TestRecordingStack =
  createNativeStackNavigator<TestRecordingStackParamList>();

export const TestRecording = () => {
  return (
    <TestRecordingStack.Navigator>
      <TestRecordingStack.Screen
        name="TestRecordingScreen"
        component={TestRecordingScreen}
        options={{ header: NavigationHeader }}
      />
      <TestRecordingStack.Screen
        name="TestRecordingResults"
        component={TestRecordingResultsScreen}
        options={{ header: NavigationHeader }}
      />
    </TestRecordingStack.Navigator>
  );
};
