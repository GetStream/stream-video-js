import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CancelCallConfirmButton } from './CancelCallButton';

describe('CancelCallConfirmButton', () => {
  it('renders a disabled toggle button when disabled', () => {
    const html = renderToStaticMarkup(<CancelCallConfirmButton disabled />);
    expect(html).toMatch(/<button[^>]* disabled=""/);
  });

  it('renders an enabled toggle button by default', () => {
    const html = renderToStaticMarkup(<CancelCallConfirmButton />);
    expect(html).toContain('<button');
    expect(html).not.toMatch(/<button[^>]* disabled=""/);
  });
});
