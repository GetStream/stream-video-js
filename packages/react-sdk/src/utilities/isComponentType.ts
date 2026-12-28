import type { ComponentType, ReactElement } from 'react';
import { isValidElement } from 'react';

export const isComponentType = <T extends {}>(
  elementOrComponent?: ComponentType<T> | ReactElement | null,
): elementOrComponent is ComponentType<T> => {
  return elementOrComponent === null
    ? false
    : !isValidElement(elementOrComponent);
};
