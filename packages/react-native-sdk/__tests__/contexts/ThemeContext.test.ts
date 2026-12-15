/**
 * Tests for the theme override type and the deep merge behind `StreamTheme`.
 *
 * The type-level assertions below check that inline overrides with primitive
 * leaves typecheck at every depth of `DeepPartial<Theme>`. They are checked by
 * `yarn test:types` rather than at runtime.
 */

import { type DeepPartial, mergeThemes } from '../../src/contexts/ThemeContext';
import { deepMerge } from '../../src/theme/deepMerge';
import { defaultTheme, resolveTheme, type Theme } from '../../src/theme/theme';

const semanticsOverride: DeepPartial<Theme> = {
  semantics: { textPrimary: '#000000' },
};

const componentStyleOverride: DeepPartial<Theme> = {
  callControls: { container: { backgroundColor: 'red' } },
};

const nestedComponentOverride: DeepPartial<Theme> = {
  avatar: { container: { base: { backgroundColor: 'red' } } },
};

const sliceOverride: DeepPartial<Theme['semantics']> = {
  textPrimary: '#000000',
};

describe('DeepPartial<Theme>', () => {
  it('accepts inline overrides at every depth', () => {
    expect(semanticsOverride.semantics?.textPrimary).toBe('#000000');
    expect(
      componentStyleOverride.callControls?.container?.backgroundColor,
    ).toBe('red');
    expect(
      nestedComponentOverride.avatar?.container?.base?.backgroundColor,
    ).toBe('red');
    expect(sliceOverride.textPrimary).toBe('#000000');
  });
});

describe('mergeThemes', () => {
  it('returns the default theme when no override is given', () => {
    expect(mergeThemes({})).toEqual(defaultTheme);
  });

  it('clones before merging so the given theme stays clean', () => {
    const dark = resolveTheme('dark');
    const before = dark.callControls?.container?.backgroundColor;
    const merged = mergeThemes({ theme: dark, style: componentStyleOverride });

    expect(merged).not.toBe(dark);
    expect(merged.callControls?.container?.backgroundColor).toBe('red');
    expect(dark.callControls?.container?.backgroundColor).toBe(before);
  });

  it('merges an override into the defaults without dropping siblings', () => {
    const merged = mergeThemes({ style: semanticsOverride });

    expect(merged.semantics.textPrimary).toBe('#000000');
    expect(merged.semantics.textSecondary).toBe(
      defaultTheme.semantics.textSecondary,
    );
    expect(merged.primitives).toEqual(defaultTheme.primitives);
  });

  it('merges deeply nested component styles', () => {
    const merged = mergeThemes({ style: componentStyleOverride });

    expect(merged.callControls?.container?.backgroundColor).toBe('red');
  });

  it('merges a block nested below the component level', () => {
    const merged = mergeThemes({ style: nestedComponentOverride });

    expect(merged.avatar.container.base.backgroundColor).toBe('red');
    // the sibling size entries the override did not name survive
    expect(merged.avatar.container['2xl']).toEqual(
      defaultTheme.avatar.container['2xl'],
    );
  });

  it('does not mutate the default theme', () => {
    const before = defaultTheme.semantics.textPrimary;
    mergeThemes({ style: semanticsOverride });

    expect(defaultTheme.semantics.textPrimary).toBe(before);
  });

  it('replaces arrays instead of merging them element-wise', () => {
    const merged = mergeThemes({
      style: {
        participantView: { container: { transform: [{ scaleX: -1 }] } },
      },
    });

    expect(merged.participantView.container.transform).toEqual([
      { scaleX: -1 },
    ]);

    const replaced = mergeThemes({
      theme: merged,
      style: {
        participantView: { container: { transform: [{ scaleY: 2 }] } },
      },
    });

    expect(replaced.participantView.container.transform).toEqual([
      { scaleY: 2 },
    ]);
  });

  it('lets null overwrite a value', () => {
    const target: Record<string, unknown> = { block: { nested: true } };

    expect(deepMerge(target, { block: null }).block).toBeNull();
  });

  it('replaces a non-object target with an object override', () => {
    const target: Record<string, unknown> = { block: 'not-an-object' };

    expect(deepMerge(target, { block: { nested: true } }).block).toEqual({
      nested: true,
    });
  });

  it('ignores undefined values in the override', () => {
    const merged = mergeThemes({
      style: { semantics: { textPrimary: undefined } },
    });

    expect(merged.semantics.textPrimary).toBe(
      defaultTheme.semantics.textPrimary,
    );
  });
});

describe('mergeThemes token overrides', () => {
  const MAGENTA = '#FF00FF';

  it('rebuilds component slots derived from an overridden token', () => {
    const merged = mergeThemes({
      style: { semantics: { accentPrimary: MAGENTA } },
    });

    expect(merged.semantics.accentPrimary).toBe(MAGENTA);
    expect(merged.lobby.icon?.color).toBe(MAGENTA);
    expect(merged.liveIndicator.container.backgroundColor).toBe(MAGENTA);
  });

  it('follows a $name reference chain within semantics', () => {
    const merged = mergeThemes({
      style: { semantics: { accentPrimary: MAGENTA } },
    });

    expect(merged.semantics.buttonPrimaryBg).toBe(MAGENTA);
    expect(merged.button.primary.container.backgroundColor).toBe(MAGENTA);
  });

  it('rebuilds slots derived from a foundations token', () => {
    const merged = mergeThemes({
      style: { foundations: { layout: { size32: 99 } } },
    });

    expect(merged.followerCount.container.height).toBe(99);
  });

  it('does not propagate across token groups', () => {
    const merged = mergeThemes({
      style: { foundations: { colors: { blue500: '#FF8800' } } },
    });

    expect(merged.foundations.colors.blue500).toBe('#FF8800');
    expect(merged.semantics.brand500).toBe(defaultTheme.semantics.brand500);
  });

  it('keeps slot overrides winning over token overrides', () => {
    const merged = mergeThemes({
      style: {
        semantics: { accentPrimary: MAGENTA },
        lobby: { icon: { color: '#00FFFF' } },
      },
    });

    expect(merged.lobby.icon?.color).toBe('#00FFFF');
    expect(merged.liveIndicator.container.backgroundColor).toBe(MAGENTA);
  });

  it('resolves against the requested color scheme', () => {
    const merged = mergeThemes({
      colorScheme: 'dark',
      style: { semantics: { accentPrimary: MAGENTA } },
    });

    expect(merged.lobby.icon?.color).toBe(MAGENTA);
    expect(merged.semantics.textPrimary).toBe(
      resolveTheme('dark').semantics.textPrimary,
    );
  });

  it('ignores token overrides on an already-resolved base', () => {
    const merged = mergeThemes({
      theme: resolveTheme('light'),
      style: { semantics: { accentPrimary: MAGENTA } },
    });

    expect(merged.semantics.accentPrimary).toBe(
      defaultTheme.semantics.accentPrimary,
    );
    expect(merged.lobby.icon?.color).toBe(defaultTheme.lobby.icon?.color);
  });

  it('still applies component style overrides on an inherited base', () => {
    // The escape hatch the limitation points at: component styles always land,
    // whatever the base was built from.
    const parent = mergeThemes({
      colorScheme: 'light',
      style: { semantics: { accentPrimary: MAGENTA } },
    });

    const child = mergeThemes({
      theme: parent,
      style: { lobby: { icon: { color: '#00FFFF' } } },
    });

    expect(child.lobby.icon?.color).toBe('#00FFFF');
    // and the parent's fully-propagated token override survives
    expect(child.button.primary.container.backgroundColor).toBe(MAGENTA);
  });
});

describe('token source isolation', () => {
  it('never writes an override back into the shared token source', () => {
    const before = resolveTheme('light').semantics.accentPrimary;

    mergeThemes({ style: { semantics: { accentPrimary: '#FF00FF' } } });

    expect(resolveTheme('light').semantics.accentPrimary).toBe(before);
    expect(resolveTheme('light').lobby.icon?.color).toBe(before);
  });

  it('returns a theme the caller can mutate without affecting later ones', () => {
    const merged = mergeThemes({});
    merged.semantics.accentPrimary = '#FF00FF';

    expect(resolveTheme('light').semantics.accentPrimary).not.toBe('#FF00FF');
  });
});
