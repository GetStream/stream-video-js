import { type TurboModule, TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  registerVideoFilters(): boolean;
}

export default TurboModuleRegistry.getEnforcing<Spec>('VideoEffectsModule');
